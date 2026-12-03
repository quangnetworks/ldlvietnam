import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppProvider } from './context.jsx';
import App from './App.jsx';
import './styles.css';
import './modern.css';
import './mobile.css';
import './theme.js';
import './viewport.js';
import { registerServiceWorker } from './push.js';

registerServiceWorker();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AppProvider>
        <App />
      </AppProvider>
    </BrowserRouter>
  </StrictMode>
);
