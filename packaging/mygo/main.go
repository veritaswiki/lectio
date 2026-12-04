// Lectio Desktop 是 MyGo 壳：负责启动随包的 Node + Python 服务，
// 等 /api/health 就绪后把 loopback 地址交给系统 WebView，退出时整组收尾子进程。
package main

import (
	"context"
	"errors"
	"log"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/egoist/mygo"
)

func main() {
	log.SetFlags(log.Ltime)
	mygo.App.SetName(appName)

	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	var (
		server   *serverProcess
		serverMu sync.Mutex
		win      *mygo.Window
	)

	stopServer := func() {
		serverMu.Lock()
		proc := server
		server = nil
		serverMu.Unlock()
		if proc != nil {
			proc.stop()
		}
	}

	mygo.App.OnSecondInstance(func([]string, string) {
		if win != nil {
			win.Show()
			win.Focus()
		}
	})

	mygo.App.WhenReady(func() {
		win = mygo.NewWindow(mygo.WindowOptions{
			Title:           appName,
			Width:           1480,
			Height:          960,
			MinWidth:        980,
			MinHeight:       640,
			BackgroundColor: "light-dark(#fafaf8, #0e0d0c)",
			TitleBarStyle:   mygo.TitleBarHiddenInset,
			StateKey:        "main",
			Page: mygo.PageOptions{
				DevTools: mygo.DevToolsAuto,
			},
		})
		win.Page().LoadHTML(statusHTML("Lectio 正在启动", "正在启动本地服务，首次启动可能需要几秒。"), "")

		fwDir, _ := mygo.App.Path(mygo.PathResources)
		resources, err := resolveResourcesDir(fwDir)
		if err != nil {
			win.Page().LoadHTML(errorHTML("找不到应用资源", "无法定位内置运行时与服务脚本。", err.Error()), "")
			return
		}

		go func() {
			proc, err := startServer(resources)
			if err != nil {
				log.Printf("[desktop] start failed: %v", err)
				win.Page().LoadHTML(errorHTML("本地服务启动失败", "请查看下方诊断日志：", err.Error()), "")
				return
			}
			serverMu.Lock()
			server = proc
			serverMu.Unlock()

			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			var healthErr error
			for {
				healthErr = proc.healthy(ctx)
				if healthErr == nil {
					break
				}
				select {
				case <-ctx.Done():
					win.Page().LoadHTML(errorHTML("服务未通过健康检查", "本地 API 探活超时。", healthErr.Error()), "")
					return
				case <-time.After(250 * time.Millisecond):
				}
			}

			// desktop=1 让前端给 macOS 原生窗口按钮留出安全区；Web 部署不受影响。
			win.Page().LoadURL(proc.baseURL() + "/?desktop=1")
			win.SetTitle(appName)
		}()
	})

	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		stopServer()
	})

	// 终端 Ctrl+C / SIGTERM 同样走正常收尾流程，确保 checkpoint 与 Python 侧车干净退出。
	sig := make(chan os.Signal, 2)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sig
		stopServer()
		mygo.App.Quit()
		select {
		case <-sig:
			os.Exit(1)
		case <-time.After(12 * time.Second):
			os.Exit(1)
		}
	}()

	if err := mygo.App.Run(); err != nil && !errors.Is(err, context.Canceled) {
		log.Fatal(err)
	}
	stopServer()
}
