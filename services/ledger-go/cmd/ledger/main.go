package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/munisp/marketingengine/services/ledger-go/internal/events"
	"github.com/munisp/marketingengine/services/ledger-go/internal/ledger"
	"github.com/munisp/marketingengine/services/ledger-go/internal/mojaloop"
)

type application struct {
	ledger   *ledger.Service
	mojaloop *mojaloop.Client
}

func environment(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func writeJSON(writer http.ResponseWriter, status int, payload any) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	_ = json.NewEncoder(writer).Encode(payload)
}

func decodeJSON(writer http.ResponseWriter, request *http.Request, target any) bool {
	request.Body = http.MaxBytesReader(writer, request.Body, 1<<20)
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeJSON(writer, http.StatusBadRequest, map[string]string{"error": "Invalid JSON payload"})
		return false
	}
	return true
}

func (app *application) transfer(writer http.ResponseWriter, request *http.Request) {
	var input ledger.Transfer
	if !decodeJSON(writer, request, &input) {
		return
	}
	// APISIX validates Keycloak OIDC and injects the authorized workspace. The
	// service still rejects a body/header tenant mismatch as defense in depth.
	if authorized := request.Header.Get("X-Workspace-ID"); authorized == "" || authorized != input.WorkspaceID {
		writeJSON(writer, http.StatusForbidden, map[string]string{"error": "Authorized workspace does not match the transfer workspace"})
		return
	}
	result, err := app.ledger.Post(request.Context(), input)
	if errors.Is(err, ledger.ErrInvalidTransfer) {
		writeJSON(writer, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if errors.Is(err, ledger.ErrEventPublish) {
		writeJSON(writer, http.StatusBadGateway, map[string]any{"error": err.Error(), "transfer": result, "retrySafe": true})
		return
	}
	if err != nil {
		writeJSON(writer, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(writer, http.StatusCreated, result)
}

func (app *application) mojaloopTransfer(writer http.ResponseWriter, request *http.Request) {
	var input struct {
		WorkspaceID string         `json:"workspaceId"`
		Destination string         `json:"destination"`
		Transfer    map[string]any `json:"transfer"`
	}
	if !decodeJSON(writer, request, &input) {
		return
	}
	authorized := request.Header.Get("X-Workspace-ID")
	if authorized == "" || authorized != input.WorkspaceID || len(input.Transfer) == 0 || input.Destination == "" {
		writeJSON(writer, http.StatusForbidden, map[string]string{"error": "A matching workspace, destination and transfer are required"})
		return
	}
	status, body, err := app.mojaloop.Forward(request.Context(), "/transfers", input.Destination, input.Transfer)
	if err != nil {
		writeJSON(writer, http.StatusServiceUnavailable, map[string]string{"error": err.Error()})
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(status)
	_, _ = writer.Write(body)
}

func routes(app *application) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(writer http.ResponseWriter, _ *http.Request) {
		writeJSON(writer, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /readyz", func(writer http.ResponseWriter, _ *http.Request) {
		writeJSON(writer, http.StatusOK, map[string]any{"status": "ready", "mojaloopConfigured": app.mojaloop.Configured()})
	})
	mux.HandleFunc("POST /v1/ledger/transfers", app.transfer)
	mux.HandleFunc("POST /v1/mojaloop/transfers", app.mojaloopTransfer)
	return http.TimeoutHandler(mux, 25*time.Second, `{"error":"request deadline exceeded"}`)
}

func main() {
	addresses := strings.Split(environment("TIGERBEETLE_ADDRESSES", "127.0.0.1:3000"), ",")
	clusterID, err := strconv.ParseUint(environment("TIGERBEETLE_CLUSTER_ID", "0"), 10, 64)
	if err != nil {
		log.Fatal("invalid TIGERBEETLE_CLUSTER_ID")
	}
	poster, err := ledger.NewTigerBeetlePoster(clusterID, addresses)
	if err != nil {
		log.Fatal(err)
	}
	defer poster.Close()
	brokers := strings.Split(environment("KAFKA_BROKERS", "127.0.0.1:9092"), ",")
	publisher := events.NewKafkaPublisher(brokers)
	defer publisher.Close()
	app := &application{
		ledger:   ledger.NewService(poster, publisher, environment("KAFKA_LEDGER_TOPIC", "marketing.ledger.transfer.v1")),
		mojaloop: mojaloop.NewClient(os.Getenv("MOJALOOP_SCHEME_ADAPTER_URL"), os.Getenv("MOJALOOP_SOURCE_FSP")),
	}
	server := &http.Server{
		Addr: ":8080", Handler: routes(app), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 90 * time.Second,
	}
	go func() {
		log.Printf("ledger service listening on %s", server.Addr)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	context, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := server.Shutdown(context); err != nil {
		log.Printf("graceful shutdown: %v", err)
	}
}
