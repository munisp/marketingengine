package ledger

import (
	"context"
	"errors"
	"testing"
)

type fakePoster struct {
	result PostingResult
	err    error
	last   Posting
}

func (fake *fakePoster) Post(_ context.Context, posting Posting) (PostingResult, error) {
	fake.last = posting
	return fake.result, fake.err
}

type fakePublisher struct {
	err   error
	topic string
}

func (fake *fakePublisher) Publish(_ context.Context, topic string, _ []byte) error {
	fake.topic = topic
	return fake.err
}

func validTransfer() Transfer {
	return Transfer{WorkspaceID: "tenant-a", ExternalEventID: "invoice-42", DebitAccountID: 101,
		CreditAccountID: 102, AmountMinor: 1250, Currency: "USD", Ledger: 1, Code: 720}
}

func TestValidate(t *testing.T) {
	valid := validTransfer()
	if err := Validate(valid); err != nil {
		t.Fatalf("valid transfer rejected: %v", err)
	}
	valid.AmountMinor = 0
	if !errors.Is(Validate(valid), ErrInvalidTransfer) {
		t.Fatal("zero amount must be rejected")
	}
	valid = validTransfer()
	valid.Currency = "usd"
	if !errors.Is(Validate(valid), ErrInvalidTransfer) {
		t.Fatal("lowercase currency must be rejected")
	}
	valid = validTransfer()
	valid.CreditAccountID = valid.DebitAccountID
	if !errors.Is(Validate(valid), ErrInvalidTransfer) {
		t.Fatal("self-transfer must be rejected")
	}
}

func TestDeterministicTransferID(t *testing.T) {
	first := TransferID("tenant-a", "event-1")
	if first != TransferID("tenant-a", "event-1") {
		t.Fatal("same tenant and event must produce the same ID")
	}
	if first == TransferID("tenant-b", "event-1") || first == TransferID("tenant-a", "event-2") {
		t.Fatal("tenant or event boundary must change the ID")
	}
}

func TestPostPublishesOnlyAfterSuccessfulPosting(t *testing.T) {
	poster := &fakePoster{result: PostingResult{Status: "created"}}
	publisher := &fakePublisher{}
	service := NewService(poster, publisher, "ledger.events")
	result, err := service.Post(context.Background(), validTransfer())
	if err != nil {
		t.Fatalf("post failed: %v", err)
	}
	if !result.ExternalCallMade || !result.EventPublished || result.Duplicate {
		t.Fatalf("unexpected result: %+v", result)
	}
	if publisher.topic != "ledger.events" {
		t.Fatalf("wrong topic: %s", publisher.topic)
	}
}

func TestExistsIsIdempotentSuccess(t *testing.T) {
	service := NewService(&fakePoster{result: PostingResult{Status: "exists"}}, &fakePublisher{}, "ledger.events")
	result, err := service.Post(context.Background(), validTransfer())
	if err != nil || !result.Duplicate {
		t.Fatalf("exists must be idempotent success: %+v %v", result, err)
	}
}

func TestKafkaFailureDoesNotErasePostedResult(t *testing.T) {
	service := NewService(&fakePoster{result: PostingResult{Status: "created"}}, &fakePublisher{err: errors.New("broker unavailable")}, "ledger.events")
	result, err := service.Post(context.Background(), validTransfer())
	if !errors.Is(err, ErrEventPublish) {
		t.Fatalf("expected publication error, got %v", err)
	}
	if !result.ExternalCallMade || result.EventPublished || result.TransferID == "" {
		t.Fatalf("posted outcome must be preserved for safe retry: %+v", result)
	}
}
