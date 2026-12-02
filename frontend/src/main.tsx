import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import { LocaleProvider } from './i18n/LocaleProvider'
import './styles.less'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider>
      <App />
    </LocaleProvider>
  </StrictMode>,
)