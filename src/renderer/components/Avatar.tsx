import React, { useRef, useState } from 'react';
import { AVATAR_LIMITS, validateAvatar } from '../../core/avatar';
import type { ViewProps } from '../app-types';

/** v0.4 member avatar: local image (converted to a data URL) or a public http(s) URL, always validated. */
export function MemberAvatar(props: { avatar?: string; name: string; color?: string; size?: number }) {
  const size = props.size ?? 40;
  const initial = (props.name || '?').trim().slice(0, 1).toUpperCase() || '?';
  if (props.avatar && /^(data:image\/|https?:\/\/)/i.test(props.avatar)) {
    return (
      <img
        className="avatar avatar-img"
        src={props.avatar}
        alt={props.name}
        style={{ width: size, height: size, objectFit: 'cover', borderRadius: size / 2, flex: '0 0 auto' }}
        referrerPolicy="no-referrer"
      />
    );
  }
  return (
    <div className="avatar" style={{ background: props.color || '#64748b', width: size, height: size, fontSize: Math.max(12, size / 2.6) }}>
      {initial}
    </div>
  );
}

interface AvatarPickerProps {
  value: string;
  name: string;
  t: ViewProps['t'];
  toast: ViewProps['toast'];
  onChange: (avatar: string) => void;
}

export function AvatarPicker(props: AvatarPickerProps) {
  const { value, name, t, toast, onChange } = props;
  const fileRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');

  const applyCandidate = (candidate: string, successKey: string) => {
    const res = validateAvatar(candidate);
    if (!res.ok) {
      toast(res.error, 'error');
      return;
    }
    onChange(res.avatar);
    if (res.avatar) toast(t(successKey), 'success');
  };

  const onFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > AVATAR_LIMITS.maxDataUrlBytes) {
      toast(t('avatar.tooLarge', { kb: Math.round(AVATAR_LIMITS.maxDataUrlBytes / 1024) }), 'error');
      return;
    }
    const dataUrl = await new Promise<string>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => resolve('');
      fr.readAsDataURL(file);
    });
    if (!dataUrl) {
      toast(t('avatar.readFailed'), 'error');
      return;
    }
    applyCandidate(dataUrl, 'avatar.saved');
  };

  return (
    <div className="field">
      <span className="label">{t('avatar.label')}</span>
      <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
        <MemberAvatar avatar={value} name={name || '?'} size={44} />
        <button type="button" className="btn small" onClick={() => fileRef.current?.click()}>
          🖼 {t('avatar.pickFile')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          style={{ display: 'none' }}
          onChange={(e) => {
            void onFile(e.target.files?.[0] || null);
            e.target.value = '';
          }}
        />
        {value && (
          <button type="button" className="btn small ghost danger" onClick={() => onChange('')}>
            ✕ {t('avatar.remove')}
          </button>
        )}
      </div>
      <div className="row mt8" style={{ gap: 6 }}>
        <input className="input grow" value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('avatar.urlPlaceholder')} />
        <button type="button" className="btn small" disabled={!url.trim()} onClick={() => applyCandidate(url.trim(), 'avatar.saved')}>
          {t('avatar.useUrl')}
        </button>
      </div>
      <div className="hint mt8">{t('avatar.hint', { kb: Math.round(AVATAR_LIMITS.maxDataUrlBytes / 1024) })}</div>
    </div>
  );
}
