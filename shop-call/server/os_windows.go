package main

import (
	"errors"
	"os"
	"os/exec"
	"runtime"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const runKey, runName = `Software\Microsoft\Windows\CurrentVersion\Run`, "ShopCall"

func openBrowser(url string) {
	exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

// keepAwake stops Windows from sleeping while the program runs (the screen may still turn off).
func keepAwake() {
	go func() {
		runtime.LockOSThread() // the request lasts as long as its thread
		const continuous, systemRequired = 0x80000000, 0x1
		windows.NewLazySystemDLL("kernel32.dll").NewProc("SetThreadExecutionState").Call(continuous | systemRequired)
		select {}
	}()
}

func autostart() (on, supported bool) {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if err != nil {
		return false, true
	}
	defer k.Close()
	v, _, err := k.GetStringValue(runName)
	return err == nil && v == autostartCommand(), true
}

func autostartCommand() string {
	exe, _ := os.Executable()
	return `"` + exe + `" -quiet`
}

func setAutostart(on bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if on {
		return k.SetStringValue(runName, autostartCommand())
	}
	if err := k.DeleteValue(runName); err != nil && !errors.Is(err, registry.ErrNotExist) {
		return err
	}
	return nil
}
