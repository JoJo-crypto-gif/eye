import { ToastProvider } from './components/ToastProvider.js';
import { AuthApp } from './features/auth/AuthApp.js';

export function App() {
  return (
    <ToastProvider>
      <AuthApp />
    </ToastProvider>
  );
}
