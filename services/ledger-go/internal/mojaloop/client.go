package mojaloop

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type Client struct {
	baseURL    string
	sourceFSP  string
	httpClient *http.Client
}

func NewClient(baseURL, sourceFSP string) *Client {
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), sourceFSP: sourceFSP, httpClient: &http.Client{Timeout: 20 * time.Second}}
}

func (client *Client) Configured() bool {
	return client.baseURL != "" && client.sourceFSP != ""
}

// Forward sends a validated transfer request to the configured Mojaloop scheme
// adapter. Quoting, party lookup, JWS signing and settlement remain the official
// Mojaloop ecosystem's responsibility; this client never simulates those steps.
func (client *Client) Forward(ctx context.Context, path string, destinationFSP string, payload any) (int, []byte, error) {
	if !client.Configured() {
		return http.StatusServiceUnavailable, nil, fmt.Errorf("Mojaloop scheme adapter is not configured")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, nil, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, client.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	request.Header.Set("Content-Type", "application/vnd.interoperability.transfers+json;version=1.0")
	request.Header.Set("Accept", "application/vnd.interoperability.transfers+json;version=1.0")
	request.Header.Set("FSPIOP-Source", client.sourceFSP)
	if destinationFSP != "" {
		request.Header.Set("FSPIOP-Destination", destinationFSP)
	}
	request.Header.Set("Date", time.Now().UTC().Format(http.TimeFormat))
	response, err := client.httpClient.Do(request)
	if err != nil {
		return 0, nil, fmt.Errorf("call Mojaloop scheme adapter: %w", err)
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return 0, nil, err
	}
	return response.StatusCode, responseBody, nil
}
