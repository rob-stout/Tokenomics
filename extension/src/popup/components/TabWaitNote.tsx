/**
 * Safari only: a quiet line under an older reading, saying how to update it
 * (open the site, or reload its tab). Styled like the Mac-source footer.
 */
export function TabWaitNote({ text }: { text: string }) {
  return (
    <div class="native-footer">
      <span class="native-footer__dot" aria-hidden="true" />
      <span class="native-footer__text">{text}</span>
    </div>
  );
}
