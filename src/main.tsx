import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerDefaultPlugins } from '@plugins/index';
import { EditorShell } from '@ui/layout/EditorShell';
import './styles/studio.css';

// Bootstrap all modular feature plugins before mounting UI
registerDefaultPlugins();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <EditorShell />
  </React.StrictMode>
);
