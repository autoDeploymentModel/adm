package service

import "admgo/internal/config"
import "admgo/internal/logging"

type SettingsService struct{}

func NewSettingsService() *SettingsService {
	return &SettingsService{}
}

func (s *SettingsService) LoadSettings() (config.Settings, error) {
	return config.LoadSettings()
}

func (s *SettingsService) SaveSettings(settings config.Settings) (config.Settings, error) {
	return config.SaveSettings(settings)
}

func (s *SettingsService) SetDebugLogging(enabled bool) error {
	logging.SetDebugEnabled(enabled)
	return nil
}
