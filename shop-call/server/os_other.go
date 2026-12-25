//go:build !windows

package main

func openBrowser(string)            {}
func keepAwake()                    {}
func autostart() (on, support bool) { return false, false }
func setAutostart(bool) error       { return nil }
