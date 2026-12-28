import { contextBridge, ipcRenderer } from 'electron'
import {
  CHANGED,
  CHANNEL,
  CLOSE_WINDOW,
  UPDATE_CHECK,
  UPDATE_DOWNLOAD,
  UPDATE_INSTALL,
  UPDATE_STATE,
  WINDOW_CONTROL,
  WINDOW_STATE
} from '../shared/channels'
import type { UpdateState } from '../shared/contracts'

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
  },
  updater: {
    state: () => ipcRenderer.invoke(UPDATE_STATE),
    check: () => ipcRenderer.invoke(UPDATE_CHECK),
    download: () => ipcRenderer.invoke(UPDATE_DOWNLOAD),
    install: () => ipcRenderer.invoke(UPDATE_INSTALL),
    onState: (callback: (state: UpdateState) => void) => {
      const listener = (_event: unknown, state: UpdateState) => callback(state)
      ipcRenderer.on(UPDATE_STATE, listener)
      return () => {
        ipcRenderer.removeListener(UPDATE_STATE, listener)
      }
    }
  }
}

contextBridge.exposeInMainWorld('collecthub', api)
