import { describe, expect, it } from 'vitest';
import { getThemePreset, THEME_PRESETS } from '@/app/utils/themePresets';

describe('tema Pink Luisices', () => {
  it('fica disponível como tema customizado claro e distinto do tema padrão', () => {
    const pink = getThemePreset('rose-atelier');
    const warmPaper = getThemePreset('light');

    expect(THEME_PRESETS).toContain(pink);
    expect(pink.category).toBe('custom');
    expect(pink.isDarkBase).toBe(false);
    expect(pink.iconName).toBe('heart');
    expect(pink.backgroundColor).toBe('#FCEBF1');
    expect(pink.backgroundColor).not.toBe(warmPaper.backgroundColor);
  });
});
