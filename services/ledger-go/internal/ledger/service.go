package ledger

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	ErrInvalidTransfer = errors.New("invalid ledger transfer")
	ErrEventPublish    = errors.New("ledger posted but event publication failed")
)

type Transfer struct {
	WorkspaceID     string `json:"workspaceId"`
	ExternalEventID string `json:"externalEventId"`
	DebitAccountID  uint64 `json:"debitAccountId"`
	CreditAccountID uint64 `json:"creditAccountId"`
	AmountMinor     uint64 `json:"amountMinor"`
	Currency        string `json:"currency"`
	Ledger          uint32 `json:"ledger"`
	Code            uint16 `json:"code"`
}

type Result struct {
	TransferID       string    `json:"transferId"`
	Status           string    `json:"status"`
	Duplicate        bool      `json:"duplicate"`
	ExternalCallMade bool      `json:"externalCallMade"`
	EventPublished   bool      `json:"eventPublished"`
	OccurredAt       time.Time `json:"occurredAt"`
}

type Posting struct {
	ID              [16]byte
	DebitAccountID  uint64
	CreditAccountID uint64
	AmountMinor     uint64
	Ledger          uint32
	Code            uint16
	WorkspaceID     string
	ExternalEventID string
}

type PostingResult struct {
	Status    string
	Timestamp uint64
}

type Poster interface {
	Post(context.Context, Posting) (PostingResult, error)
}

type Event struct {
	EventID         string    `json:"eventId"`
	EventType       string    `json:"eventType"`
	SchemaVersion   string    `json:"schemaVersion"`
	WorkspaceID     string    `json:"workspaceId"`
	ExternalEventID string    `json:"externalEventId"`
	TigerBeetleID   string    `json:"tigerbeetleTransferId"`
	DebitAccountID  uint64    `json:"debitAccountId"`
	CreditAccountID uint64    `json:"creditAccountId"`
	AmountMinor     uint64    `json:"amountMinor"`
	Currency        string    `json:"currency"`
	Ledger          uint32    `json:"ledger"`
	Code            uint16    `json:"code"`
	Status          string    `json:"status"`
	OccurredAt      time.Time `json:"occurredAt"`
}

type Publisher interface {
	Publish(context.Context, string, []byte) error
}

type Service struct {
	poster    Poster
	publisher Publisher
	topic     string
	now       func() time.Time
}

func NewService(poster Poster, publisher Publisher, topic string) *Service {
	return &Service{poster: poster, publisher: publisher, topic: topic, now: func() time.Time { return time.Now().UTC() }}
}

func Validate(input Transfer) error {
	switch {
	case strings.TrimSpace(input.WorkspaceID) == "" || len(input.WorkspaceID) > 80:
		return fmt.Errorf("%w: workspaceId is required", ErrInvalidTransfer)
	case strings.TrimSpace(input.ExternalEventID) == "" || len(input.ExternalEventID) > 200:
		return fmt.Errorf("%w: externalEventId is required", ErrInvalidTransfer)
	case input.DebitAccountID == 0 || input.CreditAccountID == 0:
		return fmt.Errorf("%w: debit and credit accounts are required", ErrInvalidTransfer)
	case input.DebitAccountID == input.CreditAccountID:
		return fmt.Errorf("%w: debit and credit accounts must differ", ErrInvalidTransfer)
	case input.AmountMinor == 0:
		return fmt.Errorf("%w: amountMinor must be positive", ErrInvalidTransfer)
	case len(input.Currency) != 3 || strings.ToUpper(input.Currency) != input.Currency:
		return fmt.Errorf("%w: currency must be an uppercase three-letter code", ErrInvalidTransfer)
	case input.Ledger == 0 || input.Code == 0:
		return fmt.Errorf("%w: ledger and code are required", ErrInvalidTransfer)
	default:
		return nil
	}
}

// TransferID deterministically maps a tenant-scoped external event to TigerBeetle's
// 128-bit identifier. Repeating the same request therefore reaches TransferExists
// instead of creating another financial movement.
func TransferID(workspaceID, externalEventID string) [16]byte {
	digest := sha256.Sum256([]byte(workspaceID + "\x00" + externalEventID))
	var id [16]byte
	copy(id[:], digest[:16])
	return id
}

func (service *Service) Post(ctx context.Context, input Transfer) (Result, error) {
	if err := Validate(input); err != nil {
		return Result{}, err
	}
	if service.poster == nil {
		return Result{}, errors.New("TigerBeetle is not configured")
	}
	id := TransferID(input.WorkspaceID, input.ExternalEventID)
	posted, err := service.poster.Post(ctx, Posting{
		ID: id, DebitAccountID: input.DebitAccountID, CreditAccountID: input.CreditAccountID,
		AmountMinor: input.AmountMinor, Ledger: input.Ledger, Code: input.Code,
		WorkspaceID: input.WorkspaceID, ExternalEventID: input.ExternalEventID,
	})
	if err != nil {
		return Result{}, fmt.Errorf("post TigerBeetle transfer: %w", err)
	}
	if posted.Status != "created" && posted.Status != "exists" {
		return Result{}, fmt.Errorf("TigerBeetle rejected transfer: %s", posted.Status)
	}
	result := Result{
		TransferID: hex.EncodeToString(id[:]), Status: "posted", Duplicate: posted.Status == "exists",
		ExternalCallMade: true, EventPublished: false, OccurredAt: service.now(),
	}
	event := Event{
		EventID: result.TransferID, EventType: "ledger.transfer.posted", SchemaVersion: "1.0.0",
		WorkspaceID: input.WorkspaceID, ExternalEventID: input.ExternalEventID, TigerBeetleID: result.TransferID,
		DebitAccountID: input.DebitAccountID, CreditAccountID: input.CreditAccountID,
		AmountMinor: input.AmountMinor, Currency: input.Currency, Ledger: input.Ledger, Code: input.Code,
		Status: result.Status, OccurredAt: result.OccurredAt,
	}
	payload, err := json.Marshal(event)
	if err != nil {
		return result, err
	}
	if service.publisher == nil {
		return result, fmt.Errorf("%w: Kafka publisher is not configured", ErrEventPublish)
	}
	if err := service.publisher.Publish(ctx, service.topic, payload); err != nil {
		return result, fmt.Errorf("%w: %v", ErrEventPublish, err)
	}
	result.EventPublished = true
	return result, nil
}
