import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { PlayerWindow } from './PlayerWindow'
import { readLocal } from './localStore'
import './styles.css'

const isPlayerWindow = new URLSearchParams(window.location.search).get('player') === '1'

const cachedTheme = readLocal<unknown>('theme', null)
if (!isPlayerWindow && (cachedTheme === 'light' || cachedTheme === 'dark')) {
  document.documentElement.dataset.theme = cachedTheme
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPlayerWindow ? <PlayerWindow /> : <App />}</StrictMode>
)
