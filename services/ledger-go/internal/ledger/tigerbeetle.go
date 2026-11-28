package ledger

import (
	"context"
	"fmt"

	tb "github.com/tigerbeetle/tigerbeetle-go"
)

type TigerBeetleClient interface {
	CreateTransfers([]tb.Transfer) ([]tb.CreateTransferResult, error)
	Close()
}

type TigerBeetlePoster struct {
	client TigerBeetleClient
}

func NewTigerBeetlePoster(clusterID uint64, addresses []string) (*TigerBeetlePoster, error) {
	client, err := tb.NewClient(tb.ToUint128(clusterID), addresses)
	if err != nil {
		return nil, fmt.Errorf("create TigerBeetle client: %w", err)
	}
	return &TigerBeetlePoster{client: client}, nil
}

func (poster *TigerBeetlePoster) Post(_ context.Context, posting Posting) (PostingResult, error) {
	// The official client is shared and thread-safe. It batches concurrent calls.
	// Cancellation is handled by shutting down the client; requests use deterministic
	// IDs because a client error does not prove the server skipped the transfer.
	results, err := poster.client.CreateTransfers([]tb.Transfer{{
		ID: tb.BytesToUint128(posting.ID), DebitAccountID: tb.ToUint128(posting.DebitAccountID),
		CreditAccountID: tb.ToUint128(posting.CreditAccountID), Amount: tb.ToUint128(posting.AmountMinor),
		Ledger: posting.Ledger, Code: posting.Code, Flags: 0, Timestamp: 0,
	}})
	if err != nil {
		return PostingResult{}, err
	}
	for _, result := range results {
		switch result.Status {
		case tb.TransferCreated:
			return PostingResult{Status: "created", Timestamp: result.Timestamp}, nil
		case tb.TransferExists:
			return PostingResult{Status: "exists", Timestamp: result.Timestamp}, nil
		default:
			return PostingResult{Status: fmt.Sprint(result.Status), Timestamp: result.Timestamp}, nil
		}
	}
	return PostingResult{}, fmt.Errorf("TigerBeetle returned no transfer result")
}

func (poster *TigerBeetlePoster) Close() {
	poster.client.Close()
}
