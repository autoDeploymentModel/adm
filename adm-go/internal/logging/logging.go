package logging

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"admgo/internal/config"
	"admgo/internal/platform"
)

type Level string

const (
	Debug Level = "debug"
	Info  Level = "info"
	Warn  Level = "warn"
	Error Level = "error"
)

const (
	logFileMaxBytes = 20 * 1024 * 1024
	logMaxBackups   = 3
)

type Logger struct {
	mu       sync.Mutex
	file     *os.File
	path     string
	level    Level
	maxBytes int64
	boot     string
	pid      int
	seq      uint64
	size     int64
}

var defaultLogger *Logger

func Path() string {
	if defaultLogger == nil {
		return ""
	}
	return defaultLogger.path
}

func Init() error {
	dir, err := config.DesktopLogDir()
	if err != nil {
		return err
	}
	return InitAt(filepath.Join(dir, "adm-desktop.jsonl"))
}

func InitAt(path string) error {
	l, err := newLogger(path, logFileMaxBytes)
	if err != nil {
		return err
	}
	defaultLogger = l

	return nil
}

func newLogger(path string, maxBytes int64) (*Logger, error) {
	l := &Logger{path: path, maxBytes: maxBytes, boot: newBootID(), pid: os.Getpid(), level: Info}
	if err := l.open(); err != nil {
		return nil, err
	}
	return l, nil
}

func newBootID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("00000000-0000-4000-8000-%012x", time.Now().UnixNano()&0xffffffffffff)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

func NewID(prefix string) string {
	if prefix == "" {
		return newBootID()
	}
	return prefix + "_" + newBootID()
}

func HashForLog(text string) string {
	var value uint64 = 0xcbf29ce484222325
	for i := 0; i < len(text); i++ {
		value ^= uint64(text[i])
		value *= 0x100000001b3
	}
	return fmt.Sprintf("%016x", value)
}

func RouteForLog(raw string) string {
	path := raw
	if i := strings.IndexAny(path, "?#"); i >= 0 {
		path = path[:i]
	}
	if path == "" {
		return "/"
	}
	if path != "/v1" && !strings.HasPrefix(path, "/v1/") {
		return "/other"
	}
	segments := strings.Split(strings.TrimPrefix(path, "/"), "/")
	for i, segment := range segments {
		prev, prev2 := "", ""
		if i > 0 {
			prev = segments[i-1]
		}
		if i > 1 {
			prev2 = segments[i-2]
		}
		switch {
		case prev == "workspaces":
			segment = "{id}"
		case prev == "sessions":
			segment = "{sid}"
		case prev == "clients":
			segment = "{client_id}"
		case prev == "providers" && prev2 == "config":
			segment = "{key}"
		case prev == "jobs" && prev2 == "lsp":
			segment = "{job_id}"
		case prev == "lsps" && segment != "start" && segment != "stop":
			segment = "{lsp}"
		case opaqueRouteSegment(segment):
			segment = "{id}"
		}
		segments[i] = segment
	}
	return "/" + strings.Join(segments, "/")
}

func opaqueRouteSegment(segment string) bool {
	if segment == "" {
		return false
	}
	if looksLikeUUID(segment) || isHexSegment(segment) {
		return true
	}
	for _, prefix := range []string{"run-", "run_", "t_", "s_", "r_", "c_", "call_", "ws_", "msg_", "doc_", "lspjob_", "temp-user-", "client_"} {
		if strings.HasPrefix(segment, prefix) && len(segment) > len(prefix)+4 {
			return true
		}
	}
	return false
}

func looksLikeUUID(segment string) bool {
	if len(segment) != 36 {
		return false
	}
	for i := 0; i < len(segment); i++ {
		ch := segment[i]
		switch i {
		case 8, 13, 18, 23:
			if ch != '-' {
				return false
			}
		default:
			if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
				return false
			}
		}
	}
	return true
}

func isHexSegment(segment string) bool {
	if len(segment) < 16 {
		return false
	}
	for i := 0; i < len(segment); i++ {
		ch := segment[i]
		if !((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')) {
			return false
		}
	}
	return true
}

func (l *Logger) threshold() int64 {
	if l.maxBytes > 0 {
		return l.maxBytes
	}
	return logFileMaxBytes
}

func (l *Logger) open() error {
	if err := os.MkdirAll(filepath.Dir(l.path), 0o755); err != nil {
		return err
	}
	if st, err := os.Stat(l.path); err == nil && st.Size() >= l.threshold() {
		l.rotateLocked()
		if l.file != nil {
			return nil
		}
	}
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	l.file = f
	if st, err := f.Stat(); err == nil {
		l.size = st.Size()
	}
	return nil
}

func (l *Logger) rotateLocked() {
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
	for i := logMaxBackups; i >= 1; i-- {
		dst := fmt.Sprintf("%s.%d", l.path, i)
		src := l.path
		if i > 1 {
			src = fmt.Sprintf("%s.%d", l.path, i-1)
		}
		if _, err := os.Stat(src); err != nil {
			continue
		}
		_ = os.Remove(dst)
		if err := os.Rename(src, dst); err != nil {
			continue
		}
	}
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	l.file = f
	l.size = 0
}

func levelRank(level Level) int {
	switch level {
	case Debug:
		return 0
	case Info:
		return 1
	case Warn:
		return 2
	case Error:
		return 3
	default:
		return 1
	}
}

func (l *Logger) SetDebugEnabled(enabled bool) {
	target := Warn
	if enabled {
		target = Debug
	}
	l.mu.Lock()
	old := l.level
	if old == target {
		l.mu.Unlock()
		return
	}
	l.level = target
	l.mu.Unlock()
	Emit(Warn, "log.level", "log.level.change", "Log level changed", map[string]any{"from": old, "to": target, "source": "config"}, nil)
}

func (l *Logger) ensureOpen() bool {
	if l.file != nil {
		return true
	}
	if err := l.open(); err != nil {
		return false
	}
	return l.file != nil
}

func (l *Logger) emit(level Level, comp, evt, msg string, attrs, trace map[string]any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if levelRank(level) < levelRank(l.level) {
		return
	}
	if !l.ensureOpen() {
		return
	}
	now := time.Now()
	if attrs == nil {
		attrs = map[string]any{}
	}
	entry := map[string]any{
		"v":      1,
		"ts":     now.Format(time.RFC3339Nano),
		"ts_ms":  now.UnixMilli(),
		"lvl":    level,
		"comp":   comp,
		"evt":    evt,
		"msg":    msg,
		"proc":   "adm-desktop",
		"pid":    l.pid,
		"boot":   l.boot,
		"origin": "desktop",
	}
	for k, v := range attrs {
		switch k {
		case "v", "ts", "ts_ms", "lvl", "comp", "evt", "msg", "proc", "pid", "boot", "seq":
			continue
		}
		if _, exists := entry[k]; !exists {
			entry[k] = v
		}
	}

	if o, ok := attrs["origin"].(string); ok && o != "" {
		entry["origin"] = o
	}
	l.seq++
	entry["seq"] = l.seq
	if len(trace) > 0 {
		entry["trace"] = trace
	}
	raw, err := json.Marshal(entry)
	if err != nil {
		return
	}
	line := append(raw, '\n')
	if l.size > 0 && l.size+int64(len(line)) > l.threshold() {
		l.rotateLocked()
		if !l.ensureOpen() {
			return
		}
	}
	n, _ := l.file.Write(line)
	l.size += int64(n)
}

func Emit(level Level, comp, evt, msg string, attrs, trace map[string]any) {
	if defaultLogger == nil {
		return
	}
	defaultLogger.emit(level, comp, evt, msg, attrs, trace)
}

func Debugf(comp, evt, msg string, attrs map[string]any) {
	Emit(Debug, comp, evt, msg, attrs, nil)
}

func Infof(comp, evt, msg string, attrs map[string]any) {
	Emit(Info, comp, evt, msg, attrs, nil)
}

func Warnf(comp, evt, msg string, attrs map[string]any) {
	Emit(Warn, comp, evt, msg, attrs, nil)
}

func Errorf(comp, evt, msg string, attrs map[string]any) {
	Emit(Error, comp, evt, msg, attrs, nil)
}

func Flush() {
	if defaultLogger == nil {
		return
	}
	defaultLogger.mu.Lock()
	defer defaultLogger.mu.Unlock()
	if defaultLogger.file != nil {
		_ = defaultLogger.file.Sync()
	}
}

func SetDebugEnabled(enabled bool) {
	if defaultLogger != nil {
		defaultLogger.SetDebugEnabled(enabled)
	}
}

func DebugLog(line string) {
	Emit(Info, "ui", "raw.line", line, map[string]any{"origin": "ui"}, nil)
}

func DebugLogBatch(entries []map[string]any) {
	for _, e := range entries {
		level := Info
		if v, ok := e["lvl"].(string); ok {
			level = Level(v)
		}
		comp := fmt.Sprint(e["comp"])
		evt := fmt.Sprint(e["evt"])
		msg := fmt.Sprint(e["msg"])
		attrs := map[string]any{}

		if m, ok := e["attrs"].(map[string]any); ok {
			for k, v := range m {
				attrs[k] = v
			}
		}
		for _, key := range []string{"origin", "doc"} {
			if v, ok := e[key]; ok {
				attrs[key] = v
			}
		}
		if v, ok := e["ui_seq"]; ok {
			attrs["ui_seq"] = v
		}
		var trace map[string]any
		if m, ok := e["trace"].(map[string]any); ok && len(m) > 0 {
			trace = m
		}
		Emit(level, comp, evt, msg, attrs, trace)
	}
}

func OpenDesktopLogDir() error {
	dir, err := config.DesktopLogDir()
	if err != nil {
		return err
	}
	return openDir(dir)
}

func OpenServerLogDir() error {
	dir, err := config.ServerLogDir()
	if err != nil {
		return err
	}
	return openDir(dir)
}

func ClearAllLogs() error {
	var paths []string
	if d, err := config.DesktopLogDir(); err == nil {
		paths = append(paths, filepath.Join(d, "adm-desktop.jsonl"))
	}
	if d, err := config.ServerLogDir(); err == nil {
		paths = append(paths, filepath.Join(d, "admAgent.jsonl"))
	}
	for _, p := range paths {
		_ = os.Truncate(p, 0)
		for i := 1; i <= 4; i++ {
			_ = os.Remove(fmt.Sprintf("%s.%d", p, i))
		}
	}
	return nil
}

func openDir(dir string) error {
	switch {
	case dir == "":
		return fmt.Errorf("日志目录为空")
	default:
		return platform.OpenPath(dir)
	}
}
