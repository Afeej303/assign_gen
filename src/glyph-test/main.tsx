import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { GlyphTestApp } from './GlyphTestApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <GlyphTestApp />
  </StrictMode>,
);
