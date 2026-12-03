import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { installTheme } from './app/theme';
import { initializeLocale } from './i18n';
import './styles.css';
import './app/shell.css';

installTheme();
initializeLocale();

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <App />
    </StrictMode>
);
