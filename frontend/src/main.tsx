import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { SelectMenuHost } from './components/SelectMenuHost';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    <SelectMenuHost />
  </React.StrictMode>
);
