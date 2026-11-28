# Ledger and payment-rail service (Go)

Real TigerBeetle posting, deterministic retry-safe IDs, at-least-once Kafka publication, and an outbound bridge to a configured Mojaloop scheme adapter.

The service does not simulate settlement. `created` and `exists` are the only accepted TigerBeetle outcomes. If Kafka fails after posting, the API returns the posted transfer ID with `retrySafe: true`; retrying uses the same ID and cannot create a second transfer.

Mojaloop party lookup, quoting, JWS signing, and settlement stay in the official Mojaloop ecosystem. Configure `MOJALOOP_SCHEME_ADAPTER_URL` and `MOJALOOP_SOURCE_FSP` for the outbound bridge; do not expose this internal service directly to the internet.

```bash
go test ./...
TIGERBEETLE_ADDRESSES=127.0.0.1:3000 \
KAFKA_BROKERS=127.0.0.1:9092 \
go run ./cmd/ledger
```
