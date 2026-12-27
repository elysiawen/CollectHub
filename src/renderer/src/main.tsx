import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { PlayerWindow } from './PlayerWindow'
import './styles.css'

const isPlayerWindow = new URLSearchParams(window.location.search).get('player') === '1'

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPlayerWindow ? <PlayerWindow /> : <App />}</StrictMode>
)
