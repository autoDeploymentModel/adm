//go:build !linux

package service

import "errors"

func installDebPackage(string) error {
	return errors.New("当前平台不支持 deb 安装")
}
