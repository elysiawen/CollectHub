import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { AuthorWindow } from './AuthorWindow'
import { PlayerWindow } from './PlayerWindow'
import { readLocal } from './localStore'
import './styles/global.css'
import './styles/author.css'
import './styles/player.css'

const params = new URLSearchParams(window.location.search)
const isPlayerWindow = params.get('player') === '1'
const isAuthorWindow = params.get('author') === '1'

const cachedTheme = readLocal<unknown>('theme', null)
if (!isPlayerWindow && (cachedTheme === 'light' || cachedTheme === 'dark')) {
  document.documentElement.dataset.theme = cachedTheme
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isPlayerWindow ? <PlayerWindow /> : isAuthorWindow ? <AuthorWindow /> : <App />}
  </StrictMode>
)
