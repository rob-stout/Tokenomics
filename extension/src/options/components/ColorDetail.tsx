import { POPUP_COLOR_LABELS, POPUP_COLORS, type PopupColor } from '../../popup-color';
import { DetailView, SettingsSection } from './rows';

interface Props {
  value: PopupColor;
  onChange: (color: PopupColor) => void;
  onBack: () => void;
}

const HELPERS: Record<PopupColor, string> = {
  full: 'The Tokenomics blues.',
  neutral: 'Greys, like the apps’ Transparent setting.',
};

/** Like the Mac's Color screen: choosing applies it straight away. */
export function ColorDetail({ value, onChange, onBack }: Props) {
  return (
    <DetailView title="Color" onBack={onBack}>
      <SettingsSection
        id="section-color"
        label="Popup color"
        footer={<p class="settings-section__note">Applies to the toolbar popup, in light and dark.</p>}
      >
        <div class="radio-group" role="radiogroup" aria-label="Color">
          {POPUP_COLORS.map((color) => (
            <label key={color} class="radio-option" data-selected={value === color ? 'true' : 'false'}>
              <input
                class="radio-option__input"
                type="radio"
                name="popup-color"
                value={color}
                checked={value === color}
                onChange={() => onChange(color)}
              />
              <span class="radio-option__indicator" aria-hidden="true" />
              <span class="radio-option__body">
                <span class="radio-option__label">{POPUP_COLOR_LABELS[color]}</span>
                <span class="radio-option__helper">{HELPERS[color]}</span>
              </span>
            </label>
          ))}
        </div>
      </SettingsSection>
    </DetailView>
  );
}
