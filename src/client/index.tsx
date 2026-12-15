import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readCapabilityProps, type TavolaCapabilityProps } from "./props.ts";
import { STYLES } from "./styles.ts";
import { TavolaView } from "./views.tsx";

const TAG_NAME = "marinara-capability-tavola";

interface ElementWithInternals extends HTMLElement {
  capabilityProps?: unknown;
  __tavolaMount?: HTMLElement;
}

class TavolaElement extends HTMLElement implements ElementWithInternals {
  static get observedAttributes() {
    return ["lang", "dir"];
  }

  capabilityProps?: unknown;
  __tavolaMount?: HTMLElement;
  private root: Root | null = null;
  private readonly onProps = () => this.renderView();

  connectedCallback() {
    const self = this as ElementWithInternals;
    if (!this.shadowRoot) {
      const shadow = this.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = STYLES;
      shadow.appendChild(style);
      const mount = document.createElement("div");
      shadow.appendChild(mount);
      self.__tavolaMount = mount;
    }
    this.removeEventListener("marinara-capability-props", this.onProps);
    this.addEventListener("marinara-capability-props", this.onProps);
    if (!this.root && self.__tavolaMount) this.root = createRoot(self.__tavolaMount);
    this.renderView();
  }

  disconnectedCallback() {
    this.removeEventListener("marinara-capability-props", this.onProps);
    queueMicrotask(() => {
      if (!this.isConnected && this.root) {
        this.root.unmount();
        this.root = null;
      }
    });
  }

  attributeChangedCallback() {
    this.renderView();
  }

  private renderView() {
    if (!this.root) return;
    const capabilityProps: TavolaCapabilityProps = readCapabilityProps(this.capabilityProps);
    const attributeDirection = this.getAttribute("dir");
    const direction: "ltr" | "rtl" =
      attributeDirection === "rtl" ||
      (!attributeDirection && capabilityProps.localization?.direction === "rtl")
        ? "rtl"
        : "ltr";
    const locale = this.getAttribute("lang") || capabilityProps.localization?.locale || "en";
    this.root.render(createElement(TavolaView, { capabilityProps, locale, direction }));
  }
}

if (typeof customElements !== "undefined" && !customElements.get(TAG_NAME)) {
  customElements.define(TAG_NAME, TavolaElement);
}

export {};
