import { clearLocalSession } from './lib/db';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { registerSyncOnReconnect } from './lib/db';
import { registerPerformanceMonitoring } from './lib/performance';
import { installApiResponseCache } from './lib/apiCache';
import './styles/tokens.css';
import './styles/app.css';

registerSyncOnReconnect();

// A rejected session (expired, deactivated, reset) signs this device out and clears cached records.
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, options) => {
  const response = await nativeFetch(input, options);
  const url = String(input?.url || input);
  if (response.status === 401 && url.includes('/api/') && !url.includes('/api/auth-login') && localStorage.getItem('token')) {
    await clearLocalSession();
    localStorage.removeItem('token');
    window.location.href = '/login';
  }
  return response;
};
// Ask the browser not to evict local records when the device runs low on space.
navigator.storage?.persist?.().catch(() => {});
installApiResponseCache();
registerPerformanceMonitoring();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
