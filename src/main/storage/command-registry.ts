import type { DownloadStore } from './downloads'
import type { InteractionTaskStore } from './interactions'

export type StorageCommand = (input: any) => unknown
export type StorageCommandMap = Record<string, StorageCommand>

export function downloadCommands(store: DownloadStore): StorageCommandMap {
  return {
    downloadedOf: (input) => store.downloadedOf(input.items),
    downloadCreateTask: (input) => store.createTask(input),
    downloadTasks: () => store.tasks(),
    downloadTask: (input) => store.getTask(input.taskId),
    downloadTaskItems: (input) => store.taskItems(input.taskId),
    downloadNextTask: () => store.nextTask(),
    downloadClaimNext: () => store.claimNext(),
    downloadControlTask: (input) => store.controlTask(input),
    downloadFinishItem: (input) => store.finishItem(input),
    downloadUpdateTask: (input) => store.updateTask(input),
    downloadTaskItemStatus: (input) => store.taskItemStatus(input),
    downloadRecalcTask: (input) => store.recalcTask(input.taskId, input.now),
    downloadClearTasks: () => store.clearTasks(),
    downloadSaveItemMeta: (input) =>
      store.saveItemMeta(input.platform, input.workId, input.sourceAccountId, input.meta, input.now),
    downloadEnsureItem: (input) =>
      store.ensureItem(
        input.platform,
        input.workId,
        input.sourceAccountId,
        input.sourceType,
        input.now,
        input.seed ?? null
      ),
    downloadFileReset: (input) => store.resetFile(input.fileId),
    downloadSaveFiles: (input) => store.saveFiles(input.platform, input.workId, input.files),
    downloadFilesByItem: (input) => store.filesByItem(input.platform, input.workId),
    downloadFileProgress: (input) => store.fileProgress(input),
    downloadFileComplete: (input) => store.fileComplete(input),
    downloadFileFailed: (input) => store.fileFailed(input.fileId, input.error),
    downloadUpdateItemStatus: (input) => store.updateItemStatus(input),
    downloadQuery: (input) => store.query(input),
    localPlayerQueue: (input) => store.playerQueue(input.filter, input.item),
    downloadItem: (input) => store.item(input.platform, input.workId),
    downloadItemDetail: (input) => store.itemDetail(input.platform, input.workId),
    downloadDeleteItem: (input) => store.deleteItem(input.platform, input.workId),
    downloadFileById: (input) => store.fileById(input.fileId),
    downloadFolders: (input) => store.folders(input.workId, input.platform),
    downloadFolderChange: (input) => store.changeFolder(input),
    downloadAddToFolder: (input) => store.addToFolder(input),
    downloadRemoveFromFolder: (input) => store.removeFromFolder(input)
  }
}

export function interactionCommands(store: InteractionTaskStore): StorageCommandMap {
  return {
    interactionCreateTask: (input) => store.createTask(input),
    interactionTasks: () => store.tasks(),
    interactionTask: (input) => store.getTask(input.taskId),
    interactionTaskItems: (input) => store.taskItems(input.taskId),
    interactionNextTask: () => store.nextTask(),
    interactionUpdateTask: (input) => store.updateTask(input),
    interactionTaskItemStatus: (input) => store.taskItemStatus(input),
    interactionRecalcTask: (input) => store.recalcTask(input.taskId, input.now),
    interactionClearTasks: () => store.clearTasks()
  }
}
