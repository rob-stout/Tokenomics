// Fluent System Icons (MIT, see icons/LICENSE.txt), one per SF Symbol on the Mac.
import refresh from './icons/arrow_clockwise_16_regular.svg'; //          arrow.clockwise
import down from './icons/chevron_down_12_regular.svg'; //                chevron.down
import back from './icons/chevron_left_12_regular.svg'; //                chevron.left
import forward from './icons/chevron_right_12_regular.svg'; //            chevron.right
import chart from './icons/data_bar_vertical_20_regular.svg'; //          chart.bar.doc.horizontal
import pc from './icons/laptop_16_regular.svg'; //                        laptopcomputer
import link from './icons/link_add_20_regular.svg'; //                    link.badge.plus
import pin from './icons/pin_16_regular.svg'; //                          pin.fill
import extension from './icons/puzzle_piece_16_regular.svg'; //           puzzlepiece.extension
import reorder from './icons/re_order_16_regular.svg'; //                 line.3.horizontal
import settings from './icons/settings_16_regular.svg'; //                gearshape
import share from './icons/share_16_regular.svg'; //                      square.and.arrow.up
import rings from './icons/target_16_regular.svg'; //                     circle.circle
import warning from './icons/warning_20_regular.svg'; //                  exclamationmark.triangle
import services from './icons/grid_dots_16_regular.svg'; //                            circle.grid.2x2
import add from './icons/add_circle_16_regular.svg'; //                                plus.circle
import bell from './icons/alert_16_regular.svg'; //                                    bell
import textSize from './icons/text_font_size_16_regular.svg'; //                       textformat.size
import color from './icons/color_16_regular.svg'; //                                   (Windows only)
import company from './icons/organization_16_regular.svg'; //                          rectangle.3.group
import startup from './icons/checkbox_checked_16_regular.svg'; //                      checkmark.square
import info from './icons/info_16_regular.svg'; //                                     info.circle
import star from './icons/star_16_regular.svg'; //                                     star
import bug from './icons/bug_16_regular.svg'; //                                       ladybug
import reset from './icons/arrow_reset_20_regular.svg'; //                             trash
import exit from './icons/power_20_regular.svg'; //                                    power
import tick from './icons/checkmark_16_regular.svg'; //                                checkmark

import claude from './services/claude.svg';
import codex from './services/codex.svg';
import copilot from './services/copilot.svg';
import cursor from './services/cursor.svg';
import elevenlabs from './services/elevenlabs.svg';
import gemini from './services/gemini.svg';
import grok from './services/grok.svg';
import leonardo from './services/leonardo.svg';
import midjourney from './services/midjourney.svg';
import perplexity from './services/perplexity.svg';
import runway from './services/runway.svg';
import stability from './services/stability.svg';
import suno from './services/suno.svg';
import udio from './services/udio.svg';

const icons = {
  refresh, down, back, forward, chart, pc, link, pin, extension, reorder, settings, share, rings, warning,
  services, add, bell, textSize, color, company, startup, info, star, bug, reset, exit, tick,
  claude, codex, copilot, cursor, elevenlabs, gemini, grok, leonardo, midjourney, perplexity, runway, stability, suno, udio,
};

/** Drawn as a mask, so every icon takes the text colour in light, dark and high contrast. */
export function Icon({ name, size }: { name: keyof typeof icons; size: number }) {
  return <span class="icon" aria-hidden="true" style={{ '--icon': `url("${icons[name].replaceAll('"', '%22')}")`, '--size': `${size}px` }} />;
}
