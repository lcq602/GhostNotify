import { computed } from 'vue';
import {
  DEFAULT_SETTINGS,
  initSettingsStore,
  resetSettings,
  settingsState,
  updateSetting,
} from '../stores/settings';

export function useSettings() {
  const theme = computed({
    get: () => settingsState.theme,
    set: (v) => updateSetting('theme', v),
  });

  return {
    settings: settingsState,
    defaultSettings: DEFAULT_SETTINGS,
    theme,
    initSettingsStore,
    updateSetting,
    resetSettings,
  };
}
