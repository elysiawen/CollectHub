import { useState } from 'react'
import { BadgeCheck, Link2, Loader2, MapPin } from 'lucide-react'
import { platformLabel, type AuthorProfile, type AuthorTarget } from '../../../shared/contracts'
import { formatNumber } from '../format'

export function AuthorHeader(props: {
  target: AuthorTarget
  profile: AuthorProfile | null
  loading: boolean
  online: boolean
  onCopy: () => void
}) {
  const { profile, target, loading, online, onCopy } = props
  const [avatarFailed, setAvatarFailed] = useState(false)
  const [bannerFailed, setBannerFailed] = useState(false)
  const name = profile?.nickname || target.author || '未知作者'
  const stats = [
    { label: '作品', value: profile?.workCount },
    { label: '粉丝', value: profile?.followerCount },
    { label: '关注', value: profile?.followingCount },
    { label: '获赞', value: profile?.likeCount }
  ]
  const showStats = stats.some((stat) => stat.value != null)
  const localOnly = !loading && !showStats && !profile?.avatarUrl && !profile?.bannerUrl &&
    !profile?.signature && !profile?.location && !profile?.verified

  return (
    <header className="author-header">
      <div className="author-landscape">
        {profile?.bannerUrl && !bannerFailed && (
          <img src={profile.bannerUrl} alt="" onError={() => setBannerFailed(true)} />
        )}
      </div>
      <div className="author-portrait">
        {profile?.avatarUrl && !avatarFailed ? (
          <img src={profile.avatarUrl} alt="" onError={() => setAvatarFailed(true)} />
        ) : (
          <span>{Array.from(name.trim())[0]?.toUpperCase() || '?'}</span>
        )}
      </div>
      <div className="author-details">
        <div className="author-heading">
          <h1 title={name}>{name}</h1>
          {profile?.verified && (
            <span className="author-verified" title="平台认证作者">
              <BadgeCheck size={20} fill="currentColor" stroke="var(--bg)" />
            </span>
          )}
          <span className="author-stamp">{platformLabel(target.platform)}</span>
          {target.authorSecUid && (
            <button className="author-link" title="复制作者主页链接" onClick={onCopy}>
              <Link2 size={17} />
            </button>
          )}
        </div>
        <div className="author-byline">
          {target.authorId && <span title={target.authorId}>ID {target.authorId}</span>}
          {profile?.location && (
            <span title={profile.location}><MapPin size={13} /> {profile.location}</span>
          )}
          {localOnly && (
            <span title={online ? '未获取到平台资料' : '已关闭联网获取作者资料'}>本地资料</span>
          )}
          {loading && <Loader2 className="spin" size={13} aria-label="正在获取作者资料" />}
        </div>
        {profile?.signature && <p title={profile.signature}>{profile.signature}</p>}
        {showStats && (
          <dl className="author-stats">
            {stats.map(({ label, value }) => (
              <div key={label} title={value?.toLocaleString()}>
                <dt>{label}</dt>
                <dd>{value == null ? '—' : formatNumber(value)}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </header>
  )
}
