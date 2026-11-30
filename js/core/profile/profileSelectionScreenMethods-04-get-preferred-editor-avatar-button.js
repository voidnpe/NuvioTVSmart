/* eslint-disable no-unused-vars */
import * as internals from "./profileSelectionScreen.js";
import { focusWithoutScroll } from "../../ui/navigation/focusWithoutScroll.js";

export function createProfileSelectionScreenMethods04() {
  const {
    getTvRuntimePerformanceProfile,
    PROFILE_BACKGROUND_ANIMATION_MS,
    getDefaultProfileColor,
    escapeHtml,
    parseHexColor,
    mixColors,
    colorToRgba,
    colorsEqual,
    fastOutSlowIn,
    findNearestByHorizontalCenter,
    buildVisualRows
  } = internals;

  return {
    getPreferredEditorAvatarButton(navigationState, referenceNode = null) {
      const avatarButtons = navigationState?.avatarButtons || [];
      if (!avatarButtons.length) {
        return null;
      }
      return (
        avatarButtons.find((node) => node.classList.contains("is-selected")) ||
        findNearestByHorizontalCenter(referenceNode, avatarButtons) ||
        avatarButtons[0] ||
        null
      );
    },
    getAvatarGridPosition(navigationState, node) {
      const rows = buildVisualRows(navigationState?.avatarButtons || []);
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const columnIndex = rows[rowIndex].nodes.indexOf(node);
        if (columnIndex !== -1) {
          return {
            rows,
            rowIndex,
            columnIndex,
            rowNodes: rows[rowIndex].nodes
          };
        }
      }
      return null;
    },
    moveEditorFocus(event, overlayRoot) {
      const code = Number(event?.keyCode || 0);
      const direction = code === 38 ? "up" : code === 40 ? "down" : code === 37 ? "left" : code === 39 ? "right" : null;
      if (!direction) {
        return false;
      }

      const navigationState = this.getEditorNavigationState();
      if (!navigationState) {
        return false;
      }

      const current = overlayRoot.querySelector(".profile-overlay-focusable.focused") || document.activeElement;
      if (!current) {
        return false;
      }

      const preferredTabButton = this.getPreferredEditorTabButton(navigationState);
      const preferredCategoryButton = this.getPreferredEditorCategoryButton(navigationState);
      const preferredContentButton = this.getPreferredEditorContentButton(navigationState, current);
      let target = null;

      if (current === navigationState.submitButton) {
        if (direction === "left") {
          target = navigationState.nameInput;
        } else if (direction === "down" || direction === "right") {
          target = preferredTabButton || preferredCategoryButton;
        }
      } else if (current === navigationState.nameInput) {
        if (direction === "up") {
          target = navigationState.submitButton;
        } else if (direction === "down") {
          target = navigationState.copySourceButton || navigationState.cancelButton || preferredCategoryButton;
        } else if (direction === "right") {
          target = preferredTabButton || preferredCategoryButton;
        }
      } else if (current === navigationState.copySourceButton) {
        if (direction === "up" || direction === "left") {
          target = navigationState.nameInput;
        } else if (direction === "down") {
          target = navigationState.cancelButton || preferredCategoryButton;
        } else if (direction === "right") {
          target = preferredTabButton || preferredCategoryButton;
        }
      } else if (current === navigationState.cancelButton) {
        if (direction === "up") {
          target = navigationState.copySourceButton || navigationState.nameInput;
        } else if (direction === "right" || direction === "down") {
          target = preferredTabButton || preferredCategoryButton;
        } else if (direction === "left") {
          target = navigationState.nameInput;
        }
      } else if (current.matches?.("[data-action='select-editor-tab']")) {
        const index = navigationState.tabButtons.indexOf(current);
        if (direction === "left") {
          target = index > 0 ? navigationState.tabButtons[index - 1] : navigationState.cancelButton;
        } else if (direction === "right") {
          target = navigationState.tabButtons[index + 1] || null;
        } else if (direction === "up") {
          target = navigationState.submitButton;
        } else if (direction === "down") {
          target = preferredContentButton;
        }
      } else if (current.matches?.("[data-action='select-avatar-category']")) {
        const index = navigationState.categoryButtons.indexOf(current);
        if (direction === "left") {
          target = index > 0 ? navigationState.categoryButtons[index - 1] : navigationState.cancelButton;
        } else if (direction === "right") {
          target = navigationState.categoryButtons[index + 1] || null;
        } else if (direction === "up") {
          target = preferredTabButton || navigationState.submitButton;
        } else if (direction === "down") {
          target = this.getPreferredEditorAvatarButton(navigationState, current);
        }
      } else if (current.matches?.("[data-action='select-avatar']")) {
        const position = this.getAvatarGridPosition(navigationState, current);
        if (!position) {
          return false;
        }
        if (direction === "left") {
          target = position.rowNodes[position.columnIndex - 1] || navigationState.cancelButton;
        } else if (direction === "right") {
          target = position.rowNodes[position.columnIndex + 1] || null;
        } else if (direction === "up") {
          const previousRow = position.rows[position.rowIndex - 1];
          target = previousRow
            ? findNearestByHorizontalCenter(current, previousRow.nodes)
            : preferredCategoryButton ||
              this.getEditorCategoryButtonForAvatar(navigationState, current.dataset.avatarId) ||
              findNearestByHorizontalCenter(current, navigationState.categoryButtons) ||
              preferredTabButton;
        } else if (direction === "down") {
          const nextRow = position.rows[position.rowIndex + 1];
          target = nextRow ? findNearestByHorizontalCenter(current, nextRow.nodes) : null;
        }
      } else if (current.matches?.("[data-action='select-background']")) {
        const rows = buildVisualRows(navigationState.backgroundButtons || []);
        const rowIndex = rows.findIndex((row) => row.nodes.includes(current));
        if (rowIndex < 0) {
          return false;
        }
        const row = rows[rowIndex];
        const columnIndex = row.nodes.indexOf(current);
        if (direction === "left") {
          target = row.nodes[columnIndex - 1] || navigationState.cancelButton;
        } else if (direction === "right") {
          target = row.nodes[columnIndex + 1] || null;
        } else if (direction === "up") {
          const previousRow = rows[rowIndex - 1];
          target = previousRow
            ? findNearestByHorizontalCenter(current, previousRow.nodes)
            : preferredTabButton || navigationState.submitButton;
        } else if (direction === "down") {
          const nextRow = rows[rowIndex + 1];
          target = nextRow ? findNearestByHorizontalCenter(current, nextRow.nodes) : null;
        }
      }

      if (!target) {
        return false;
      }

      event?.preventDefault?.();
      target.focus();
      return true;
    },
    moveProfileFocus(event) {
      const code = Number(event?.keyCode || 0);
      const direction = code === 37 ? "left" : code === 39 ? "right" : code === 38 ? "up" : code === 40 ? "down" : null;
      if (!direction) {
        return false;
      }
      if (direction === "up" || direction === "down") {
        return false;
      }

      const cards = Array.from(this.container?.querySelectorAll(".profile-card") || []);
      if (!cards.length) {
        return false;
      }

      const current =
        this.container?.querySelector(".profile-card.focused") ||
        (document.activeElement?.matches?.(".profile-card") ? document.activeElement : null) ||
        cards[0];
      const currentIndex = cards.indexOf(current);
      if (currentIndex === -1) {
        return false;
      }

      const nextIndex = direction === "left" ? currentIndex - 1 : currentIndex + 1;
      if (nextIndex < 0 || nextIndex >= cards.length) {
        event?.preventDefault?.();
        return true;
      }

      event?.preventDefault?.();
      focusWithoutScroll(cards[nextIndex]);
      return true;
    },
    // The screen colour follows the focused profile over 520 ms. The picker's
    // gradient is linear in the profile colour: every pixel is the theme's
    // part plus a fixed share of the profile colour. So the theme's part is
    // painted once per screen, on a shade layer that lets that share through,
    // and the profile colour is a plain colour underneath it. A layer of one
    // colour needs no raster, so a focus change paints nothing: two such
    // layers hold the old and the new colour and the compositor cross-fades
    // the top one on the same curve, which shows the gradient of the
    // interpolated colour on every frame, as the old per-frame repaint did.
    updateBackground(colorHex) {
      const screen = this.container?.querySelector(".profile-screen");
      if (!screen) return;

      const screenChanged = this._bgScreen !== screen;
      this._bgScreen = screen;
      if (screenChanged) {
        const shade = screen.querySelector("[data-role='profile-screen-tint-shade']");
        if (shade) {
          shade.style.background = this.buildBackgroundShadeStyle();
        }
      }
      const targetColor = parseHexColor(colorHex, parseHexColor(getDefaultProfileColor()));
      if (!screenChanged && colorsEqual(this._bgTargetColor, targetColor)) {
        return;
      }
      const now = performance.now();
      const fading = this.isBackgroundFading(now);
      if (!fading && colorsEqual(this._bgCurrentColor, targetColor)) {
        this._bgTargetColor = targetColor;
        if (screenChanged) {
          this.showBackgroundColor(screen, targetColor, this.getBackgroundThemeColors());
        }
        return;
      }
      this._bgTargetColor = targetColor;
      const themeColors = this.getBackgroundThemeColors();

      if (
        getTvRuntimePerformanceProfile().isPerformanceConstrained ||
        globalThis.document?.body?.classList?.contains("performance-constrained")
      ) {
        this.showBackgroundColor(screen, targetColor, themeColors);
        return;
      }

      const fromColor = this.getBackgroundColorAt(now) || targetColor;
      const base = screen.querySelector("[data-role='profile-screen-tint-base']");
      const top = screen.querySelector("[data-role='profile-screen-tint-top']");
      if (!base || !top) {
        this.showBackgroundColor(screen, targetColor, themeColors);
        return;
      }
      const topShown = !screenChanged && this._bgTopShown === true;
      if (fading || screenChanged) {
        // Mid-fade (or on a new screen) neither layer shows the current colour
        // alone: hold it underneath and fade the new one in from nothing.
        base.style.backgroundColor = colorToRgba(fromColor);
        top.style.backgroundColor = colorToRgba(targetColor);
        this.setBackgroundTopOpacity(top, 0, false);
        this.setBackgroundTopOpacity(top, 1, true);
        this._bgTopShown = true;
      } else if (topShown) {
        base.style.backgroundColor = colorToRgba(targetColor);
        this.setBackgroundTopOpacity(top, 0, true);
        this._bgTopShown = false;
      } else {
        top.style.backgroundColor = colorToRgba(targetColor);
        this.setBackgroundTopOpacity(top, 1, true);
        this._bgTopShown = true;
      }
      this._bgFade = { startedAt: now, from: fromColor, to: targetColor };
      this._bgCurrentColor = targetColor;
    },
    isBackgroundFading(now) {
      return Boolean(this._bgFade) && now - this._bgFade.startedAt < PROFILE_BACKGROUND_ANIMATION_MS;
    },
    // The colour on screen at `now`: the fade's colour while it runs.
    getBackgroundColorAt(now) {
      if (!this.isBackgroundFading(now)) {
        return this._bgCurrentColor;
      }
      const { startedAt, from, to } = this._bgFade;
      const eased = fastOutSlowIn(Math.min((now - startedAt) / PROFILE_BACKGROUND_ANIMATION_MS, 1));
      return {
        r: Math.round(from.r + (to.r - from.r) * eased),
        g: Math.round(from.g + (to.g - from.g) * eased),
        b: Math.round(from.b + (to.b - from.b) * eased)
      };
    },
    showBackgroundColor(screen, color, themeColors) {
      this._bgFade = null;
      this._bgCurrentColor = color;
      const base = screen.querySelector("[data-role='profile-screen-tint-base']");
      const top = screen.querySelector("[data-role='profile-screen-tint-top']");
      if (!base || !top) {
        screen.style.background = this.buildBackgroundStyleFromColor(color, themeColors);
        return;
      }
      base.style.backgroundColor = colorToRgba(color);
      this.setBackgroundTopOpacity(top, 0, false);
      this._bgTopShown = false;
    },
    // Animated by the stylesheet's transition, or set at once.
    setBackgroundTopOpacity(top, opacity, animate) {
      if (animate) {
        top.style.opacity = String(opacity);
        return;
      }
      top.style.transition = "none";
      top.style.opacity = String(opacity);
      void getComputedStyle(top).opacity;
      top.style.transition = "";
    },
    updateProfileBackground(profile) {
      const layer = this.container?.querySelector("[data-role='profile-screen-background']");
      if (!layer) {
        return;
      }
      const imageUrl = String(this.getProfileBackgroundImageUrl(profile) || "").trim();
      if (String(layer.dataset.imageUrl || "") === imageUrl) {
        return;
      }
      layer.dataset.imageUrl = imageUrl;
      layer.innerHTML = imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="" aria-hidden="true"/>` : "";
      layer.classList.toggle("has-image", Boolean(imageUrl));
      if (imageUrl) {
        const image = layer.querySelector("img");
        image?.addEventListener("error", () => {
          if (String(layer.dataset.imageUrl || "") !== imageUrl) {
            return;
          }
          layer.dataset.imageUrl = "";
          layer.classList.remove("has-image");
          layer.innerHTML = "";
        });
      }
    },
    buildBackgroundStyle(colorHex) {
      const accent = parseHexColor(colorHex, parseHexColor(getDefaultProfileColor()));
      return this.buildBackgroundStyleFromColor(accent, this.getBackgroundThemeColors());
    },
    getBackgroundThemeColors() {
      if (this._bgThemeColors) {
        return this._bgThemeColors;
      }
      const rootStyles = getComputedStyle(document.documentElement);
      this._bgThemeColors = {
        background: parseHexColor(rootStyles.getPropertyValue("--bg-color"), {
          r: 13,
          g: 13,
          b: 13
        }),
        elevated: parseHexColor(rootStyles.getPropertyValue("--bg-elevated"), {
          r: 26,
          g: 26,
          b: 26
        })
      };
      return this._bgThemeColors;
    },
    // The theme's part of the gradient below: what is left of it when the
    // profile colour is taken out of the vertical gradient's stops (30 % at
    // the top, 14 % at 42 %, none at the bottom). The horizontal gradient's
    // share (26 %, 8 %, none) is the layer's mask in the stylesheet.
    buildBackgroundShadeStyle(themeColors = null) {
      const { background, elevated } = themeColors || this.getBackgroundThemeColors();
      return `linear-gradient(180deg, ${colorToRgba(elevated, 0.7)} 0%, ${colorToRgba(background, 0.86)} 42%, ${colorToRgba(background, 1)} 100%)`;
    },
    buildBackgroundStyleFromColor(accent, themeColors = null) {
      const { background, elevated } = themeColors || this.getBackgroundThemeColors();
      const gradientTop = mixColors(elevated, accent, 0.3);
      const gradientMid = mixColors(background, accent, 0.14);
      return `
          linear-gradient(90deg, ${colorToRgba(accent, 0.26)} 0%, ${colorToRgba(accent, 0.08)} 45%, rgba(0, 0, 0, 0) 72%, rgba(0, 0, 0, 0) 100%),
          linear-gradient(180deg, ${colorToRgba(gradientTop, 1)} 0%, ${colorToRgba(gradientMid, 1)} 42%, ${colorToRgba(background, 1)} 100%)
        `;
    }
  };
}
