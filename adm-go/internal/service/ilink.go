package service

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	wxbot "github.com/corespeed-io/wechatbot/golang"
	qrcode "github.com/skip2/go-qrcode"
	"github.com/wailsapp/wails/v3/pkg/application"

	"admgo/internal/agent"
	"admgo/internal/config"
	"admgo/internal/logging"
)

const (
	ilinkCredFile  = "wechatbot_credentials.json"
	ilinkStateFile = "ilink_state.json"
	ilinkHelpText  = "🤖 ADM Agent 指令：\n/stop  取消当前任务\n/status  查看运行状态\n/help  显示本帮助\n\n消息会进入电脑端当前打开的会话。"
	ilinkChunkSize = 1800
)

type ilinkPersist struct {
	Enabled    bool   `json:"enabled"`
	BotID      string `json:"bot_id"`
	OwnerWXID  string `json:"owner_wx_id"`
	FollowMode bool   `json:"follow_mode"`
}

type ilinkRunRoute struct {
	UserID    string
	SessionID string
}

type ILinkService struct {
	mgr *agent.Manager

	mu        sync.Mutex
	state     string
	errMsg    string
	qrImg     string
	qrURL     string
	retry     bool
	botID     string
	msgIn     int64
	msgOut    int64
	persist   ilinkPersist
	bot       *wxbot.Bot
	loginBusy bool

	loginCancel   context.CancelFunc
	verifyCh      chan string
	bridgeRunning bool
	bridgeCancel  context.CancelFunc
	currentSess   string
	runs          map[string]ilinkRunRoute
	greeted       bool
	unsubSSE      func()
}

func NewILinkService(mgr *agent.Manager) *ILinkService {
	s := &ILinkService{
		mgr:   mgr,
		state: "stopped",
		runs:  map[string]ilinkRunRoute{},
	}
	s.loadPersist()
	return s
}

func (s *ILinkService) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	if app := application.Get(); app != nil {
		s.unsubSSE = app.Event.On("agent-sse-event", func(e *application.CustomEvent) {
			s.handleSSEEvent(e.Data)
		})
	}
	go s.autoResume()
	return nil
}

func (s *ILinkService) ServiceShutdown() error {
	if s.unsubSSE != nil {
		s.unsubSSE()
		s.unsubSSE = nil
	}
	s.stopLogin()
	s.stopBridge(false)
	return nil
}

func (s *ILinkService) GetILinkStatus() map[string]any {
	dataDir, _ := config.DataDir()
	s.mu.Lock()
	defer s.mu.Unlock()
	payload := s.statusLocked(dataDir)
	return payload
}

func (s *ILinkService) StartILinkLogin() error {
	dataDir, err := config.DataDir()
	if err != nil {
		return fmt.Errorf("读取数据目录失败: %w", err)
	}
	s.stopBridge(false)

	s.mu.Lock()
	if s.loginBusy {
		s.mu.Unlock()
		return fmt.Errorf("正在登录中，请稍候")
	}
	if s.loginCancel != nil {
		s.loginCancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	ch := make(chan string, 1)
	s.loginBusy = true
	s.loginCancel = cancel
	s.verifyCh = ch
	s.state = "waiting_scan"
	s.errMsg = ""
	s.qrImg = ""
	s.qrURL = ""
	s.retry = false
	payload := s.statusLocked(dataDir)
	s.mu.Unlock()

	emitEvent("ilink-status", payload)
	go s.loginFlow(ctx, dataDir, ch)
	return nil
}

func (s *ILinkService) CancelILinkLogin() error {
	s.mu.Lock()
	cancel := s.loginCancel
	busy := s.loginBusy
	s.mu.Unlock()
	if busy && cancel != nil {
		cancel()
	}
	s.setState("stopped", "")
	return nil
}

func (s *ILinkService) SubmitILinkVerifyCode(code string) error {
	code = strings.TrimSpace(code)
	if code == "" {
		return fmt.Errorf("配对码不能为空")
	}
	s.mu.Lock()
	ch := s.verifyCh
	waiting := s.state == "waiting_verify_code"
	s.mu.Unlock()
	if !waiting || ch == nil {
		return fmt.Errorf("当前不需要配对码")
	}
	select {
	case ch <- code:
		return nil
	default:
		return fmt.Errorf("配对码已提交，请等待验证")
	}
}

func (s *ILinkService) StartILinkBridge() error {
	dataDir, err := config.DataDir()
	if err != nil {
		return fmt.Errorf("读取数据目录失败: %w", err)
	}
	if !ilinkCredsExist(dataDir) {
		return fmt.Errorf("尚未绑定微信，请先扫码绑定")
	}
	s.mu.Lock()
	s.persist.Enabled = true
	s.mu.Unlock()
	s.savePersist()
	return s.startBridge(dataDir)
}

func (s *ILinkService) StopILinkBridge() error {
	s.mu.Lock()
	s.persist.Enabled = false
	s.mu.Unlock()
	s.savePersist()
	s.stopBridge(true)
	return nil
}

func (s *ILinkService) UnbindILink() error {
	s.stopLogin()
	s.stopBridge(false)
	dataDir, err := config.DataDir()
	if err != nil {
		return fmt.Errorf("读取数据目录失败: %w", err)
	}
	_ = os.Remove(filepath.Join(dataDir, ilinkCredFile))
	_ = os.Remove(filepath.Join(dataDir, ilinkStateFile))
	s.mu.Lock()
	s.persist = ilinkPersist{}
	s.botID = ""
	s.msgIn = 0
	s.msgOut = 0
	s.state = "stopped"
	s.errMsg = ""
	s.qrImg = ""
	s.qrURL = ""
	s.retry = false
	s.greeted = false
	payload := s.statusLocked(dataDir)
	s.mu.Unlock()
	emitEvent("ilink-status", payload)
	return nil
}

func (s *ILinkService) SetILinkFollow(enabled bool) error {
	s.mu.Lock()
	s.persist.FollowMode = enabled
	payload := s.statusLocked("")
	s.mu.Unlock()
	s.savePersist()
	emitEvent("ilink-status", payload)
	return nil
}

func (s *ILinkService) SetILinkCurrentSession(sessionID string) error {
	s.mu.Lock()
	s.currentSess = strings.TrimSpace(sessionID)
	s.mu.Unlock()
	return nil
}

func (s *ILinkService) loginFlow(ctx context.Context, dataDir string, verifyCh chan string) {
	defer func() {
		s.mu.Lock()
		s.loginBusy = false
		s.loginCancel = nil
		s.verifyCh = nil
		s.mu.Unlock()
	}()

	bot := wxbot.New(wxbot.Options{
		CredPath: filepath.Join(dataDir, ilinkCredFile),
		LogLevel: "info",
		BotAgent: "ADM-Go/0.1.0",
		OnQRURL: func(url string) {
			img := qrDataURL(url)
			s.mu.Lock()
			s.state = "waiting_scan"
			s.errMsg = ""
			s.qrImg = img
			s.qrURL = url
			s.retry = false
			payload := s.statusLocked(dataDir)
			s.mu.Unlock()
			emitEvent("ilink-status", payload)
		},
		OnScanned: func() {
			logging.Infof("desktop.ilink", "desktop.ilink.scanned", "iLink QR scanned", nil)
		},
		OnExpired: func() {
			logging.Warnf("desktop.ilink", "desktop.ilink.qr_expired", "iLink QR expired", nil)
		},
		OnError: func(err error) {
			logging.Warnf("desktop.ilink", "desktop.ilink.login_error", "iLink login callback error", map[string]any{"error": err.Error()})
		},
		OnVerifyCode: func(isRetry bool) (string, error) {
			s.mu.Lock()
			s.state = "waiting_verify_code"
			s.retry = isRetry
			payload := s.statusLocked(dataDir)
			s.mu.Unlock()
			emitEvent("ilink-status", payload)

			select {
			case code := <-verifyCh:
				return code, nil
			case <-time.After(180 * time.Second):
				return "", fmt.Errorf("配对码输入超时")
			case <-ctx.Done():
				return "", ctx.Err()
			}
		},
	})

	creds, err := bot.Login(ctx, true)
	if err != nil {
		if ctx.Err() == nil {
			s.setState("error", "扫码绑定失败: "+err.Error())
		}
		return
	}
	if ctx.Err() != nil {
		return
	}

	s.mu.Lock()
	s.botID = creds.AccountID
	s.persist.BotID = creds.AccountID
	s.persist.Enabled = true
	s.state = "stopped"
	s.errMsg = ""
	s.loginBusy = false
	s.loginCancel = nil
	s.verifyCh = nil
	payload := s.statusLocked(dataDir)
	s.mu.Unlock()
	s.savePersist()
	emitEvent("ilink-status", payload)

	if err := s.startBridge(dataDir); err != nil {
		s.setState("error", err.Error())
	}
}

func (s *ILinkService) startBridge(dataDir string) error {
	s.mu.Lock()
	if s.bridgeRunning {
		s.mu.Unlock()
		return nil
	}
	if s.loginBusy {
		s.mu.Unlock()
		return fmt.Errorf("正在扫码绑定，请稍候")
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.bridgeRunning = true
	s.bridgeCancel = cancel
	s.greeted = false
	s.state = "running"
	s.errMsg = ""
	payload := s.statusLocked(dataDir)
	s.mu.Unlock()
	emitEvent("ilink-status", payload)

	go s.runBridge(ctx, dataDir)
	return nil
}

func (s *ILinkService) runBridge(ctx context.Context, dataDir string) {
	var bot *wxbot.Bot
	defer func() {
		s.mu.Lock()
		if s.bot != bot {
			s.mu.Unlock()
			return
		}
		s.bridgeRunning = false
		s.bridgeCancel = nil
		s.bot = nil
		if s.state == "running" {
			s.state = "stopped"
		}
		payload := s.statusLocked(dataDir)
		s.mu.Unlock()
		emitEvent("ilink-status", payload)
	}()

	bot = wxbot.New(wxbot.Options{
		CredPath: filepath.Join(dataDir, ilinkCredFile),
		LogLevel: "info",
		BotAgent: "ADM-Go/0.1.0",
		OnQRURL: func(url string) {
			img := qrDataURL(url)
			s.mu.Lock()
			s.state = "waiting_scan"
			s.qrImg = img
			s.qrURL = url
			s.errMsg = ""
			payload := s.statusLocked(dataDir)
			s.mu.Unlock()
			emitEvent("ilink-status", payload)
		},
		OnScanned: func() {
			logging.Infof("desktop.ilink", "desktop.ilink.scanned", "iLink QR scanned", nil)
		},
		OnExpired: func() {
			logging.Warnf("desktop.ilink", "desktop.ilink.qr_expired", "iLink QR expired", nil)
		},
		OnError: func(err error) {
			logging.Warnf("desktop.ilink", "desktop.ilink.poll_error", "iLink poll error", map[string]any{"error": err.Error()})
		},
		OnVerifyCode: func(isRetry bool) (string, error) {
			s.mu.Lock()
			s.state = "waiting_verify_code"
			s.retry = isRetry
			if s.verifyCh == nil {
				s.verifyCh = make(chan string, 1)
			}
			ch := s.verifyCh
			payload := s.statusLocked(dataDir)
			s.mu.Unlock()
			emitEvent("ilink-status", payload)
			select {
			case code := <-ch:
				return code, nil
			case <-time.After(180 * time.Second):
				return "", fmt.Errorf("配对码输入超时")
			case <-ctx.Done():
				return "", ctx.Err()
			}
		},
	})
	bot.OnMessage(func(msg *wxbot.IncomingMessage) {
		if msg == nil {
			return
		}
		copied := *msg
		go s.processIncoming(bot, &copied)
	})

	s.mu.Lock()
	s.bot = bot
	s.mu.Unlock()

	if _, err := bot.Login(ctx, false); err != nil {
		if ctx.Err() == nil {
			s.setState("error", "微信登录失效，请重新绑定: "+err.Error())
		}
		return
	}
	if ctx.Err() != nil {
		return
	}

	s.mu.Lock()
	s.state = "running"
	s.errMsg = ""
	s.qrImg = ""
	s.qrURL = ""
	payload := s.statusLocked(dataDir)
	s.mu.Unlock()
	emitEvent("ilink-status", payload)

	if err := bot.Run(ctx); err != nil && ctx.Err() == nil {
		s.setState("error", "微信连接已断开: "+err.Error())
	}
}

func (s *ILinkService) stopLogin() {
	s.mu.Lock()
	cancel := s.loginCancel
	busy := s.loginBusy
	s.mu.Unlock()
	if busy && cancel != nil {
		cancel()
	}
}

func (s *ILinkService) stopBridge(emit bool) {
	s.mu.Lock()
	bot := s.bot
	cancel := s.bridgeCancel
	running := s.bridgeRunning
	s.bot = nil
	s.bridgeCancel = nil
	s.bridgeRunning = false
	if running {
		s.state = "stopped"
	}
	var payload map[string]any
	if emit && running {
		payload = s.statusLocked("")
	}
	s.mu.Unlock()

	if bot != nil {
		bot.Stop()
	}
	if cancel != nil {
		cancel()
	}
	if payload != nil {
		emitEvent("ilink-status", payload)
	}
}

func (s *ILinkService) autoResume() {
	dataDir, err := config.DataDir()
	if err != nil {
		return
	}
	s.mu.Lock()
	enabled := s.persist.Enabled
	s.mu.Unlock()
	if !enabled || !ilinkCredsExist(dataDir) {
		return
	}
	time.Sleep(2 * time.Second)
	if err := s.startBridge(dataDir); err != nil {
		logging.Warnf("desktop.ilink", "desktop.ilink.autostart_failed", "iLink autostart failed", map[string]any{"error": err.Error()})
	}
}

func (s *ILinkService) processIncoming(bot *wxbot.Bot, msg *wxbot.IncomingMessage) {
	from := strings.TrimSpace(msg.UserID)
	if from == "" {
		return
	}

	s.mu.Lock()
	needSave := false
	if s.persist.OwnerWXID == "" {
		s.persist.OwnerWXID = from
		needSave = true
	}
	owner := s.persist.OwnerWXID
	follow := s.persist.FollowMode
	if s.state != "running" {
		s.state = "running"
	}
	s.msgIn++
	s.mu.Unlock()
	if needSave {
		s.savePersist()
	}
	if owner != from {
		logging.Infof("desktop.ilink", "desktop.ilink.ignore_sender", "ignored non-owner sender", map[string]any{"wx_user": shortWXID(from)})
		return
	}
	if !follow {
		s.reply(bot, msg, "微信消息接收已关闭。请在电脑端 Agent 页模型选择旁开启「💬 微信」开关。")
		return
	}

	s.mu.Lock()
	needGreet := !s.greeted
	s.greeted = true
	s.mu.Unlock()
	if needGreet {
		s.reply(bot, msg, ilinkHelpText)
	}

	text := strings.TrimSpace(msg.Text)
	if text == "" && msg.Type == wxbot.ContentVoice {
		parts := make([]string, 0, len(msg.Voices))
		for _, v := range msg.Voices {
			if t := strings.TrimSpace(v.Text); t != "" {
				parts = append(parts, t)
			}
		}
		text = strings.Join(parts, "\n")
	}

	attachments := make([]map[string]any, 0, 1)
	if msg.Type == wxbot.ContentImage {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		media, err := bot.Download(ctx, msg)
		cancel()
		if err != nil {
			s.reply(bot, msg, "❌ 图片下载失败："+err.Error())
			return
		}
		if media == nil {
			s.reply(bot, msg, "❌ 图片获取失败（消息中未找到可下载的媒体），请重发。")
			return
		}
		name := media.FileName
		if name == "" {
			name = "wechat-image.jpg"
		}
		mime := "image/jpeg"
		switch strings.ToLower(filepath.Ext(name)) {
		case ".png":
			mime = "image/png"
		case ".gif":
			mime = "image/gif"
		case ".bmp":
			mime = "image/bmp"
		case ".webp":
			mime = "image/webp"
		}
		attachments = append(attachments, map[string]any{
			"file_name":  name,
			"mime_type":  mime,
			"content":    base64.StdEncoding.EncodeToString(media.Data),
			"size_bytes": len(media.Data),
		})
	}

	if text == "" && len(attachments) == 0 {
		if msg.Type != wxbot.ContentText {
			s.reply(bot, msg, "暂不支持该消息类型，请发送文字或图片。")
		}
		return
	}

	summary := text
	if summary == "" {
		summary = "[图片]"
	}
	s.emitActivity("in", from, summary)

	if len(attachments) == 0 && strings.HasPrefix(text, "/") {
		s.handleCommand(bot, msg, text)
		return
	}
	s.forwardToAgent(bot, msg, from, text, attachments)
}

func (s *ILinkService) handleCommand(bot *wxbot.Bot, msg *wxbot.IncomingMessage, text string) {
	cmd := strings.ToLower(strings.Fields(text)[0])
	ws := s.mgr.ActiveWorkspace()
	switch cmd {
	case "/help", "/h":
		s.reply(bot, msg, ilinkHelpText)
	case "/stop":
		s.mu.Lock()
		sid := s.currentSess
		s.mu.Unlock()
		if ws == "" || sid == "" {
			s.reply(bot, msg, "当前没有正在运行的任务。")
			return
		}
		path := fmt.Sprintf("/v1/workspaces/%s/agent/sessions/%s/cancel", ws, sid)
		status, _, err := s.mgr.RawRequest(http.MethodPost, path, map[string]any{}, 30*time.Second)
		if err != nil {
			s.reply(bot, msg, "取消失败："+err.Error())
			return
		}
		if status == http.StatusOK || status == http.StatusAccepted || status == http.StatusNoContent {
			s.reply(bot, msg, "⏹️ 已发送取消指令。")
		} else {
			s.reply(bot, msg, fmt.Sprintf("取消失败：HTTP %d", status))
		}
	case "/status":
		if ws == "" {
			s.reply(bot, msg, "📊 状态\nAgent 服务：未就绪")
			return
		}
		v, err := s.mgr.HTTPRequest(http.MethodGet, "/v1/workspaces/"+ws+"/agent", nil)
		if err != nil {
			s.reply(bot, msg, "📊 状态\nAgent 信息获取失败："+err.Error())
			return
		}
		info, _ := v.(map[string]any)
		model, provider, busy := "", "", false
		if cfg, ok := info["model_cfg"].(map[string]any); ok {
			model, _ = cfg["model"].(string)
			provider, _ = cfg["provider"].(string)
		}
		busy, _ = info["is_busy"].(bool)
		if model == "" {
			model = "未知"
		}
		if provider == "" {
			provider = "未知"
		}
		running := "否"
		if busy {
			running = "是"
		}
		s.reply(bot, msg, fmt.Sprintf("📊 状态\n模型：%s (%s)\n运行中：%s", model, provider, running))
	default:
		s.reply(bot, msg, "未知指令，发送 /help 查看可用指令。")
	}
}

func (s *ILinkService) forwardToAgent(bot *wxbot.Bot, msg *wxbot.IncomingMessage, from, text string, attachments []map[string]any) {
	ws := s.mgr.ActiveWorkspace()
	if ws == "" {
		if _, err := s.mgr.Start(""); err != nil {
			s.reply(bot, msg, "⏳ Agent 服务尚未就绪："+err.Error())
			return
		}
		ws = s.mgr.ActiveWorkspace()
	}
	if ws == "" {
		s.reply(bot, msg, "⏳ Agent 服务尚未就绪，请先在电脑端打开 Agent 页。")
		return
	}

	s.mu.Lock()
	sid := s.currentSess
	s.mu.Unlock()
	if sid == "" {
		s.reply(bot, msg, "请先在电脑端 Agent 页打开（或新建）一个会话，微信消息将进入该会话。")
		return
	}

	runID := newILinkRunID()
	s.mu.Lock()
	s.runs[runID] = ilinkRunRoute{UserID: from, SessionID: sid}
	s.mu.Unlock()

	prompt := "[来自微信远程消息]\n" + text
	if text == "" {
		prompt = "[来自微信远程消息]\n（用户发来一张图片，请查看并处理）"
	}
	body := map[string]any{
		"session_id": sid,
		"run_id":     runID,
		"prompt":     prompt,
	}
	if len(attachments) > 0 {
		body["attachments"] = attachments
	}
	path := fmt.Sprintf("/v1/workspaces/%s/agent", ws)
	status, raw, err := s.mgr.RawRequest(http.MethodPost, path, body, 180*time.Second)
	if err != nil {
		s.dropRun(runID)
		s.reply(bot, msg, "❌ 发送失败："+err.Error())
		return
	}
	switch status {
	case http.StatusOK, http.StatusAccepted:
		return
	case http.StatusConflict:
		s.dropRun(runID)
		s.reply(bot, msg, "⚠️ 上一个任务仍在执行且无法排队，请稍后再试。")
	case http.StatusNotFound:
		s.dropRun(runID)
		s.reply(bot, msg, "桌面当前会话已失效，请在电脑端重新打开一个会话后重发。")
	default:
		s.dropRun(runID)
		snippet := strings.TrimSpace(string(raw))
		if len([]rune(snippet)) > 200 {
			snippet = string([]rune(snippet)[:200])
		}
		s.reply(bot, msg, fmt.Sprintf("❌ 发送失败：HTTP %d %s", status, snippet))
	}
}

func (s *ILinkService) handleSSEEvent(data any) {
	outer := toMap(data)
	if outer == nil {
		return
	}
	etype, _ := outer["type"].(string)
	if etype != "run_complete" {
		return
	}
	inner := toMap(outer["data"])
	if inner == nil {
		return
	}
	if nested := toMap(inner["payload"]); nested != nil {
		inner = nested
	}
	runID, _ := inner["run_id"].(string)
	sessionID, _ := inner["session_id"].(string)

	s.mu.Lock()
	key := ""
	if runID != "" {
		if _, ok := s.runs[runID]; ok {
			key = runID
		}
	}
	if key == "" && sessionID != "" {
		for k, r := range s.runs {
			if r.SessionID == sessionID {
				key = k
				break
			}
		}
	}
	route, ok := s.runs[key]
	if ok {
		delete(s.runs, key)
	}
	bot := s.bot
	s.mu.Unlock()
	if !ok || bot == nil {
		return
	}

	text, _ := inner["text"].(string)
	errText := formatILinkError(inner["error"])
	cancelled, _ := inner["cancelled"].(bool)

	reply := text
	switch {
	case errText != "":
		reply = "❌ 执行出错：" + errText
	case cancelled:
		reply = "⏹️ 任务已取消。"
	case strings.TrimSpace(text) == "":
		reply = "✅ 任务完成（无文本输出）。"
	}
	s.sendToUser(bot, route.UserID, reply)
}

func (s *ILinkService) reply(bot *wxbot.Bot, msg *wxbot.IncomingMessage, text string) {
	if bot == nil || msg == nil || strings.TrimSpace(text) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := bot.Reply(ctx, msg, text); err != nil {
		logging.Warnf("desktop.ilink", "desktop.ilink.reply_failed", "iLink reply failed", map[string]any{"error": err.Error()})
		return
	}
	s.mu.Lock()
	s.msgOut++
	s.mu.Unlock()
	s.emitActivity("out", msg.UserID, text)
}

func (s *ILinkService) sendToUser(bot *wxbot.Bot, userID, text string) {
	if bot == nil || userID == "" || strings.TrimSpace(text) == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	chunks := splitILinkText(text, ilinkChunkSize)
	for _, chunk := range chunks {
		if err := bot.Send(ctx, userID, chunk); err != nil {
			logging.Warnf("desktop.ilink", "desktop.ilink.send_failed", "iLink send failed", map[string]any{"error": err.Error()})
			return
		}
	}
	s.mu.Lock()
	s.msgOut++
	s.mu.Unlock()
	s.emitActivity("out", userID, text)
}

func (s *ILinkService) emitActivity(direction, wxUser, summary string) {
	summary = strings.TrimSpace(summary)
	if len([]rune(summary)) > 80 {
		summary = string([]rune(summary)[:80]) + "…"
	}
	emitEvent("ilink-activity", map[string]any{
		"ts":        time.Now().UnixMilli(),
		"direction": direction,
		"wx_user":   shortWXID(wxUser),
		"summary":   summary,
	})
}

func (s *ILinkService) dropRun(runID string) {
	s.mu.Lock()
	delete(s.runs, runID)
	s.mu.Unlock()
}

func (s *ILinkService) setState(state, errMsg string) {
	dataDir, _ := config.DataDir()
	s.mu.Lock()
	s.state = state
	s.errMsg = errMsg
	if state != "waiting_scan" {
		s.qrImg = ""
		s.qrURL = ""
	}
	if state != "waiting_verify_code" {
		s.retry = false
	}
	payload := s.statusLocked(dataDir)
	s.mu.Unlock()
	emitEvent("ilink-status", payload)
}

func (s *ILinkService) statusLocked(dataDir string) map[string]any {
	if dataDir == "" {
		dataDir, _ = config.DataDir()
	}
	owner := shortWXID(s.persist.OwnerWXID)
	payload := map[string]any{
		"state":   s.state,
		"bound":   ilinkCredsExist(dataDir),
		"enabled": s.persist.Enabled,
		"bot_id":  s.botID,
		"owner":   owner,
		"error":   s.errMsg,
		"msg_in":  s.msgIn,
		"msg_out": s.msgOut,
		"follow":  s.persist.FollowMode,
	}
	if s.state == "waiting_scan" && (s.qrImg != "" || s.qrURL != "") {
		payload["qrcode_img"] = s.qrImg
		payload["qrcode_url"] = s.qrURL
	}
	if s.state == "waiting_verify_code" {
		payload["retry"] = s.retry
	}
	return payload
}

func (s *ILinkService) loadPersist() {
	dataDir, err := config.DataDir()
	if err != nil {
		return
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, ilinkStateFile))
	if err != nil {
		return
	}
	var p ilinkPersist
	if err := json.Unmarshal(raw, &p); err != nil {
		return
	}
	s.mu.Lock()
	s.persist = p
	s.botID = p.BotID
	s.mu.Unlock()
}

func (s *ILinkService) savePersist() {
	dataDir, err := config.DataDir()
	if err != nil {
		return
	}
	s.mu.Lock()
	p := s.persist
	s.mu.Unlock()
	raw, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return
	}
	path := filepath.Join(dataDir, ilinkStateFile)
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		logging.Warnf("desktop.ilink", "desktop.ilink.persist_failed", "save iLink state failed", map[string]any{"error": err.Error()})
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		logging.Warnf("desktop.ilink", "desktop.ilink.persist_failed", "rename iLink state failed", map[string]any{"error": err.Error()})
	}
}

func ilinkCredsExist(dataDir string) bool {
	if dataDir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(dataDir, ilinkCredFile))
	return err == nil && !info.IsDir()
}

func shortWXID(wxID string) string {
	head := strings.SplitN(wxID, "@", 2)[0]
	runes := []rune(head)
	if len(runes) <= 6 {
		return head
	}
	return string(runes[len(runes)-6:])
}

func qrDataURL(content string) string {
	if strings.TrimSpace(content) == "" {
		return ""
	}
	png, err := qrcode.Encode(content, qrcode.Medium, 320)
	if err != nil {
		return ""
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)
}

func newILinkRunID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err == nil {
		return "wx-" + hex.EncodeToString(b[:])
	}
	return fmt.Sprintf("wx-%016x", time.Now().UnixNano())
}

func splitILinkText(text string, limit int) []string {
	if limit <= 0 {
		return []string{text}
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return []string{text}
	}
	var out []string
	for len(runes) > limit {
		out = append(out, string(runes[:limit]))
		runes = runes[limit:]
	}
	if len(runes) > 0 {
		out = append(out, string(runes))
	}
	return out
}

func formatILinkError(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(x)
	case map[string]any:
		for _, key := range []string{"message", "error", "detail"} {
			if s, _ := x[key].(string); strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
		raw, _ := json.Marshal(x)
		return string(raw)
	default:
		return strings.TrimSpace(fmt.Sprint(x))
	}
}

func toMap(v any) map[string]any {
	switch x := v.(type) {
	case nil:
		return nil
	case map[string]any:
		return x
	default:
		raw, err := json.Marshal(v)
		if err != nil {
			return nil
		}
		var m map[string]any
		if err := json.Unmarshal(raw, &m); err != nil {
			return nil
		}
		return m
	}
}
