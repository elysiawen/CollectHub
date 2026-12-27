import { contextBridge, ipcRenderer } from 'electron'
import { CHANGED, CHANNEL, CLOSE_WINDOW, WINDOW_CONTROL, WINDOW_STATE } from '../shared/channels'

const api = {
  invoke: (command: string, input: unknown) => ipcRenderer.invoke(CHANNEL, command, input),
  onChanged: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on(CHANGED, listener)
    return () => {
      ipcRenderer.removeListener(CHANGED, listener)
    }
  },
  closeWindow: () => ipcRenderer.send(CLOSE_WINDOW),
  windowControl: (action: string) => ipcRenderer.send(WINDOW_CONTROL, action),
  onWindowState: (callback: (state: { maximized: boolean }) => void) => {
    const listener = (_event: unknown, state: { maximized: boolean }) => callback(state)
    ipcRenderer.on(WINDOW_STATE, listener)
    return () => {
      ipcRenderer.removeListener(WINDOW_STATE, listener)
    }
  }
}

contextBridge.exposeInMainWorld('collecthub', api)
