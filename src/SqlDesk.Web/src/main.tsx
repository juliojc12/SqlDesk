import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/fira-code/400.css'
import '@fontsource/fira-code/500.css'
import '@fontsource/fira-code/600.css'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary'

// A borda das ilhas acende perto do ponteiro: só a ilha sob ele é atualizada.
window.addEventListener('pointermove', (e) => {
  const island = (e.target as Element | null)?.closest?.<HTMLElement>('.island')
  if (!island) return
  const box = island.getBoundingClientRect()
  island.style.setProperty('--mx', `${e.clientX - box.left}px`)
  island.style.setProperty('--my', `${e.clientY - box.top}px`)
}, { passive: true })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
