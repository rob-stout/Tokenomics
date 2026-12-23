/**
 * An AI Connections second line: where it's read (browser extension or Mac
 * app icon), then its status. Brighter when there's something to do.
 */

import type { RowStatus, Source } from '../connections-layout';
import { IconSourceBrowser, IconSourceMac } from './icons';

export function SourceIcon({ source }: { source: Source }) {
  return source === 'mac' ? <IconSourceMac /> : <IconSourceBrowser />;
}

export function SourceStatus({ status, id }: { status: RowStatus; id?: string }) {
  return (
    <span class={`source-status${status.attention ? ' source-status--attention' : ''}`} id={id}>
      <span class="source-status__icons">
        {status.sources.map((s, i) => (
          <SourceIcon key={`${s}${i}`} source={s} />
        ))}
      </span>
      <span class="source-status__text">{status.text}</span>
    </span>
  );
}

/** The key above the list: what the two icons mean. */
export function SourceKey() {
  return (
    <p class="source-key">
      <span class="source-key__item">
        <IconSourceBrowser />
        Read in your browser
      </span>
      <span class="source-key__item">
        <IconSourceMac />
        Read by the Mac app
      </span>
    </p>
  );
}
