import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './App';

// No <StrictMode>: its double render would double-apply the console view's incremental sync.
createRoot(document.getElementById('root')!).render(<App />);
