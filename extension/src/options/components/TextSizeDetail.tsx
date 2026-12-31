import { TEXT_SCALE, TEXT_SIZE_LABELS, TEXT_SIZES, type TextSize } from '../../text-size';
import { DetailView, SettingsSection } from './rows';

interface Props {
  value: TextSize;
  onChange: (size: TextSize) => void;
  onBack: () => void;
}

const HELPERS: Record<TextSize, string> = {
  compact: 'The standard size.',
  medium: 'Bigger text in a wider popup.',
  large: 'The biggest text, in the widest popup.',
};

/** The popup's bar label size (popup.css .usage-bar__label), for the sample line. */
const SAMPLE_BASE_PX = 11;

/** Like the Mac's Text Size screen: choosing a size applies it straight away. */
export function TextSizeDetail({ value, onChange, onBack }: Props) {
  return (
    <DetailView title="Text size" onBack={onBack}>
      <SettingsSection
        id="section-text-size"
        label="Popup text"
        footer={<p class="settings-section__note">Applies to the toolbar popup, which resizes to fit.</p>}
      >
        <div class="radio-group" role="radiogroup" aria-label="Text size">
          {TEXT_SIZES.map((size) => (
            <label key={size} class="radio-option" data-selected={value === size ? 'true' : 'false'}>
              <input
                class="radio-option__input"
                type="radio"
                name="text-size"
                value={size}
                checked={value === size}
                onChange={() => onChange(size)}
              />
              <span class="radio-option__indicator" aria-hidden="true" />
              <span class="radio-option__body">
                <span class="radio-option__label">{TEXT_SIZE_LABELS[size]}</span>
                <span class="radio-option__helper">{HELPERS[size]}</span>
              </span>
            </label>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection id="section-text-size-sample" label="Sample">
        {/* Decorative: the radio above already says which size is chosen. */}
        <p class="text-size-sample" aria-hidden="true" style={{ fontSize: `${SAMPLE_BASE_PX * TEXT_SCALE[value]}px` }}>
          Session · Resets in 2h 59m
        </p>
      </SettingsSection>
    </DetailView>
  );
}
