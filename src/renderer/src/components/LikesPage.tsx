import { Heart } from 'lucide-react'
import { platformLabel, type Account, type Snapshot } from '../../../shared/contracts'
import { call } from '../api'
import type { Notify, SortOption } from './LibraryUI'
import { WorkBrowserPage } from './WorkBrowserPage'
import type { QueueEntry } from './Player'

const SORT_OPTIONS: SortOption[] = [
  { value: 'published', label: '按发布时间' },
  { value: 'collected', label: '按采集先后' },
  { value: 'liked', label: '按点赞先后' }
]

export function LikesPage(props: {
  snapshot: Snapshot
  account: Account | null
  notify: Notify
  onPlay: (entries: QueueEntry[], startIndex: number) => void
  onOpenAccountDialog: () => void
}) {
  const { snapshot, account, notify, onPlay, onOpenAccountDialog } = props
  const task =
    account && snapshot.collection?.accountId === account.id ? snapshot.collection : null

  const startTask = async (mode: 'new' | 'full') => {
    if (!account) return
    await call('collectionStart', { accountId: account.id, mode })
    notify(
      mode === 'new'
        ? '已开始采集新增喜欢，遇到已采集作品后会自动停止。'
        : '已开始全量采集喜欢列表，进度会实时更新。',
      'info'
    )
  }

  const controlTask = async (action: 'pause' | 'resume' | 'stop') => {
    if (!account || !task) return
    await call('collectionControl', { accountId: account.id, taskId: task.id, action })
    if (action === 'stop') notify('已停止采集，已采集的数据已保留。', 'info')
  }

  const login = async () => {
    if (!account) return
    await call('login', { accountId: account.id })
    notify(`已打开${platformLabel(account.platform)}登录窗口，请在窗口中完成登录。`, 'info')
  }

  return (
    <WorkBrowserPage
      account={account}
      snapshot={snapshot}
      notify={notify}
      onPlay={onPlay}
      onOpenAccountDialog={onOpenAccountDialog}
      title="喜欢"
      subtitle="拉取并浏览账号的喜欢作品，支持最高画质下载。"
      loadingLabel="正在加载喜欢列表…"
      noAccountIcon={<Heart size={32} />}
      noAccountDescription="先添加并登录一个账号，再开始采集喜欢作品。"
      kind="likes"
      scope="likes"
      source="likes"
      sortOptions={SORT_OPTIONS}
      task={task}
      runningText={task?.mode === 'new' ? '正在采集新增' : '正在继续历史采集'}
      pausedFallback="任务已暂停。"
      completedFallback="上次采集已完成。"
      loginDescription={(account) =>
        `该账号尚未登录${platformLabel(account.platform)}，完成登录后才能采集喜欢列表与播放作品。`
      }
      emptyIcon={<Heart size={30} />}
      emptyTitle={(isDefault) => (isDefault ? '还没有喜欢作品' : '没有符合条件的作品')}
      emptyDescription={(isDefault) =>
        isDefault
          ? '点击“全量采集”拉取全部历史喜欢，或点“采集新增”只检查新增。'
          : '换个关键词或筛选条件试试。'
      }
      startTask={startTask}
      controlTask={controlTask}
      login={login}
    />
  )
}
