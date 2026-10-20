import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { installMock } from './lib/mock'
import { configureMotion } from './lib/motion'
import './index.css'

installMock()
configureMotion()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
