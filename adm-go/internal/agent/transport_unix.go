//go:build !windows

package agent

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

func DefaultEndpoint() Endpoint {
	uid := os.Getuid()
	dir := os.Getenv("XDG_RUNTIME_DIR")
	if dir == "" {
		dir = os.TempDir()
	}
	path := filepath.Join(dir, "admAgent-"+strconv.Itoa(uid)+".sock")
	if len(path) > 104 {
		path = filepath.Join("/tmp", "admAgent-"+strconv.Itoa(uid)+".sock")
	}
	return Endpoint{Address: path, Display: "unix://" + path}
}

func dialEndpoint(ctx context.Context, ep Endpoint) (net.Conn, error) {
	d := net.Dialer{Timeout: 2 * time.Second}
	return d.DialContext(ctx, "unix", ep.Address)
}
