import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import es from '../../../public/locales/es.json';
import { LanguageProvider, useLanguage } from '../LanguageContext';

function Labels() {
  const { t, isLoading } = useLanguage();
  return <><span>{t('common.home')}</span><span>{isLoading ? 'loading' : 'loaded'}</span></>;
}

test('starts with English and loads the saved locale', async () => {
  const originalFetch = global.fetch;
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.setItem('language', 'es');
  let resolveResponse!: (response: Response) => void;
  global.fetch = jest.fn(() => new Promise<Response>(resolve => { resolveResponse = resolve; }));
  try {
    render(<LanguageProvider><Labels /></LanguageProvider>);
    expect(screen.getByText('Home')).toBeInTheDocument();
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(warn).not.toHaveBeenCalled();

    resolveResponse({ ok: true, json: async () => es } as Response);
    await waitFor(() => expect(screen.getByText('Inicio')).toBeInTheDocument());
    expect(screen.getByText('loaded')).toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledWith('/locales/es.json');
    expect(warn).not.toHaveBeenCalled();
  } finally {
    localStorage.clear();
    global.fetch = originalFetch;
    warn.mockRestore();
  }
});

test('still warns for missing keys', async () => {
  const originalFetch = global.fetch;
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => es });
  localStorage.setItem('language', 'es');
  function MissingLabel() {
    const { t, isLoading } = useLanguage();
    return <><span>{t('common.doesNotExist')}</span><span>{isLoading ? 'loading' : 'loaded'}</span></>;
  }
  try {
    render(<LanguageProvider><MissingLabel /></LanguageProvider>);
    await waitFor(() => expect(screen.getByText('loaded')).toBeInTheDocument());
    expect(screen.getByText('doesNotExist')).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith('Missing translation: common.doesNotExist');
  } finally {
    localStorage.clear();
    global.fetch = originalFetch;
    warn.mockRestore();
  }
});
