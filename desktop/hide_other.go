//go:build !windows

package main

import (
	"context"
	"os/exec"
)

func hideWindow(*exec.Cmd) {}

func killTree(*exec.Cmd) {}

func windowsHouse(context.Context, string, house, ...string) (string, error) { panic("Windows only") }
func runWindowsHouse() error                                                 { panic("Windows only") }
