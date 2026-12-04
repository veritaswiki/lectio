package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const maxRingLines = 80

// loopbackHTTPClient 显式禁用系统 HTTP_PROXY，防止 Surge/Clash 等本地代理截断 127.0.0.1 探活请求。
var loopbackHTTPClient = &http.Client{
	Transport: &http.Transport{Proxy: nil},
	Timeout:   3 * time.Second,
}

type readyInfo struct {
	Host    string `json:"host"`
	Port    int    `json:"port"`
	PID     int    `json:"pid"`
	DataDir string `json:"data_dir"`
}

type serverProcess struct {
	cmd       *exec.Cmd
	readyPath string
	info      readyInfo
	output    *ringBuffer
	mu        sync.Mutex
	done      chan struct{}
	started   bool
}

// ringBuffer 保留最近的启动日志，便于把「服务没起来」直接显示到窗口。
type ringBuffer struct {
	mu    sync.Mutex
	lines []string
}

func (b *ringBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, line := range strings.Split(string(p), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		b.lines = append(b.lines, line)
		if len(b.lines) > maxRingLines {
			b.lines = b.lines[len(b.lines)-maxRingLines:]
		}
	}
	return len(p), nil
}

func (b *ringBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.Join(b.lines, "\n")
}

func reservePort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port, nil
}

func startServer(resources string) (*serverProcess, error) {
	node := nodeBinaryPath(resources)
	if _, err := os.Stat(node); err != nil {
		return nil, fmt.Errorf("Node runtime missing: %s", node)
	}

	data, err := dataDir()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(data, 0o755); err != nil {
		return nil, err
	}
	seeded, err := ensureSeed(resources, data)
	if err != nil {
		return nil, err
	}
	if seeded {
		log.Printf("[desktop] seeded bundled data into %s", data)
	} else if err := ensureDailyBackup(resources, data); err != nil {
		log.Printf("[desktop] backup skipped: %v", err)
	}

	port, err := reservePort()
	if err != nil {
		return nil, err
	}
	state, err := os.MkdirTemp("", "lectio-desktop-")
	if err != nil {
		return nil, err
	}
	readyPath := filepath.Join(state, "ready.json")
	python := pythonLauncherPath(resources)

	cmd := exec.Command(node, "--experimental-strip-types", filepath.Join(resources, "app", "server", "standalone.ts"))
	cmd.Dir = filepath.Join(resources, "app")
	cmd.Env = append(os.Environ(),
		"LECTIO_HOST=127.0.0.1",
		fmt.Sprintf("LECTIO_PORT=%d", port),
		"LECTIO_READY_FILE="+readyPath,
		"LECTIO_DATA_DIR="+data,
		"LECTIO_PYTHON="+python,
		"PYTHONNOUSERSITE=1",
		fmt.Sprintf("LECTIO_PARENT_PID=%d", os.Getpid()),
		"LECTIO_DESKTOP=1",
		"SYMBIOTE_DESKTOP=1",
	)
	logBuf := &ringBuffer{}
	cmd.Stdout = io.MultiWriter(logBuf, os.Stdout)
	cmd.Stderr = io.MultiWriter(logBuf, os.Stderr)
	configureProcessGroup(cmd)

	if err := cmd.Start(); err != nil {
		_ = os.RemoveAll(state)
		return nil, err
	}

	proc := &serverProcess{
		cmd:       cmd,
		readyPath: readyPath,
		output:    logBuf,
		done:      make(chan struct{}),
		started:   true,
	}
	go func() {
		if err := cmd.Wait(); err != nil {
			log.Printf("[desktop] Node server exited: %v", err)
		}
		close(proc.done)
	}()

	deadline := time.Now().Add(90 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-proc.done:
			_ = os.RemoveAll(state)
			return nil, fmt.Errorf("Node server exited before ready:\n%s", logBuf.String())
		default:
		}
		if raw, err := os.ReadFile(readyPath); err == nil {
			var info readyInfo
			if json.Unmarshal(raw, &info) == nil && info.Port > 0 {
				proc.info = info
				return proc, nil
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	proc.stop()
	return nil, fmt.Errorf("Node server did not become ready in 90s:\n%s", logBuf.String())
}

func (p *serverProcess) baseURL() string {
	return fmt.Sprintf("http://%s:%d", p.info.Host, p.info.Port)
}

func (p *serverProcess) healthy(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.baseURL()+"/api/health", nil)
	if err != nil {
		return err
	}
	res, err := loopbackHTTPClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("health status %d", res.StatusCode)
	}
	return nil
}

func (p *serverProcess) stop() {
	if p == nil {
		return
	}
	p.mu.Lock()
	if !p.started || p.cmd == nil || p.cmd.Process == nil {
		p.mu.Unlock()
		return
	}
	select {
	case <-p.done:
		p.mu.Unlock()
		_ = os.RemoveAll(filepath.Dir(p.readyPath))
		return
	default:
	}
	p.mu.Unlock()

	terminateProcessGroup(p.cmd)
	select {
	case <-p.done:
	case <-time.After(8 * time.Second):
		killProcessGroup(p.cmd)
		select {
		case <-p.done:
		case <-time.After(3 * time.Second):
		}
	}
	_ = os.RemoveAll(filepath.Dir(p.readyPath))
}
