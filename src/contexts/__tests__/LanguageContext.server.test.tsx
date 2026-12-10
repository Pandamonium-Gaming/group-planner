/**
 * @jest-environment node
 */
import React from 'react';
import { renderToString } from 'react-dom/server';
import { LanguageProvider, useLanguage } from '../LanguageContext';

function HomeLabel() {
  const { t } = useLanguage();
  return <span>{t('common.home')}</span>;
}

test('server rendering uses the default locale without a missing translation warning', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(renderToString(<LanguageProvider><HomeLabel /></LanguageProvider>)).toBe('<span>Home</span>');
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});
