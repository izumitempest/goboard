import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { RouterProvider } from 'react-router-dom';
import { MotionConfig, LazyMotion } from 'framer-motion';
import { ThemeProvider } from './contexts/ThemeContext';
import { AuthProvider } from './contexts/AuthContext';
import { ToastProvider } from './components/Toast';
import { ErrorBoundary } from './components/ErrorBoundary';
import { UserCacheProvider } from './contexts/UserCacheContext';
import { router } from './router';
import { startVisitTracker } from './services/visitTracker';

// GoBoard's own visit counter for /stats (no third-party analytics). Follows every
// route change, including pages outside the main layout.
startVisitTracker(window.location.pathname, (onPath) => {
  router.subscribe((state) => onPath(state.location.pathname));
});

// ─── Global Network & Chunk Load Error Handlers ───

// Catch Vite dynamic chunk preload errors (e.g. after new deployments or network drops)
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  const reloadKey = 'goboard_preload_reload';
  if (typeof sessionStorage !== 'undefined' && !sessionStorage.getItem(reloadKey) && navigator.onLine) {
    sessionStorage.setItem(reloadKey, 'true');
    window.location.reload();
  }
});

// Suppress known Firebase 12.x internal assertion crash when auth token fails while offline
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  const msg = String(reason?.message || reason || '');
  if (
    msg.includes('FIRESTORE') &&
    msg.includes('INTERNAL ASSERTION FAILED') &&
    (msg.includes('auth/network-request-failed') || msg.includes('3c6b'))
  ) {
    // Gracefully prevent unhandled rejection noise when offline
    event.preventDefault();
  }
});

// Reset chunk reload lock on successful application load
window.addEventListener('load', () => {
  setTimeout(() => {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('goboard_preload_reload');
    }
  }, 3000);
});

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const loadMotionFeatures = () => import('./utils/motionFeatures').then((mod) => mod.default);

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <ToastProvider>
            <UserCacheProvider>
              {/* Respect the OS "reduce motion" setting: framer-motion drops movement
                  (slides, scales, springs) and keeps opacity fades. */}
              <MotionConfig reducedMotion="user">
                {/* Components use the lightweight `m` (imported as `motion`); the
                    animation engine loads separately. `strict` stops a full
                    `motion` component sneaking the whole library back in. */}
                <LazyMotion features={loadMotionFeatures} strict>
                  <RouterProvider router={router} />
                </LazyMotion>
              </MotionConfig>
            </UserCacheProvider>
          </ToastProvider>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
