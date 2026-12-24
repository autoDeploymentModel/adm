//go:build windows

package agent

import (
	"context"
	"net"
	"os"
	"strings"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func currentUserSID() string {
	token, err := windows.OpenCurrentProcessToken()
	if err != nil {
		return strings.ToLower(strings.TrimSpace(os.Getenv("USERNAME")))
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil || user == nil || user.User.Sid == nil {
		return strings.ToLower(strings.TrimSpace(os.Getenv("USERNAME")))
	}
	return user.User.Sid.String()
}

func DefaultEndpoint() Endpoint {
	addr := `\\.\pipe\admAgent-` + currentUserSID() + `.sock`
	return Endpoint{Address: addr, Display: "npipe://" + addr}
}

func dialEndpoint(ctx context.Context, ep Endpoint) (net.Conn, error) {
	return winio.DialPipeContext(ctx, ep.Address)
}
