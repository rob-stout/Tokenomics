import { TEXT_SIZE_LABELS, TEXT_SIZES, type TextSize } from '../../text-size';
import { DetailView, SettingsSection } from './rows';

interface Props {
  value: TextSize;
  onChange: (size: TextSize) => void;
  onBack: () => void;
}

const HELPERS: Record<TextSize, string> = {
  compact: 'Smaller text in a narrower popup.',
  default: 'The standard size.',
  large: 'Bigger text in a wider popup.',
};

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
    </DetailView>
  );
}
