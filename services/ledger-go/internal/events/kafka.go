package events

import (
	"context"
	"fmt"
	"time"

	"github.com/segmentio/kafka-go"
)

type KafkaPublisher struct {
	writer *kafka.Writer
}

func NewKafkaPublisher(brokers []string) *KafkaPublisher {
	return &KafkaPublisher{writer: &kafka.Writer{
		Addr: kafka.TCP(brokers...), RequiredAcks: kafka.RequireAll,
		BatchTimeout: 25 * time.Millisecond, AllowAutoTopicCreation: false,
	}}
}

func (publisher *KafkaPublisher) Publish(ctx context.Context, topic string, payload []byte) error {
	if topic == "" {
		return fmt.Errorf("Kafka topic is required")
	}
	return publisher.writer.WriteMessages(ctx, kafka.Message{Topic: topic, Key: nil, Value: payload})
}

func (publisher *KafkaPublisher) Close() error {
	return publisher.writer.Close()
}
