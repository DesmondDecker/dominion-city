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
installApiResponseCache();
registerPerformanceMonitoring();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
