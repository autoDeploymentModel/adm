package agent

import (
	"context"
	"net"
	"net/http"
	"time"
)

type Endpoint struct {
	Address string
	Display string
}

func HTTPClient(timeout time.Duration) *http.Client {
	ep := DefaultEndpoint()
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return dialEndpoint(ctx, ep)
		},
		MaxIdleConns:       16,
		IdleConnTimeout:    90 * time.Second,
		DisableCompression: false,
		ForceAttemptHTTP2:  false,
	}
	return &http.Client{Transport: tr, Timeout: timeout}
}

func DefaultEndpointDisplay() string {
	return DefaultEndpoint().Display
}
