import React from "react";
import { Platform } from "react-native";
import { WebView } from "react-native-webview";

// Some iOS builds load an empty document even when the HTML source is present.
// Restore the supplied document only when the loaded page has no visible text.
export default function DocumentWebView({ html }) {
  const restoreEmptyDocument = `
    (function() {
      setTimeout(function() {
        var body = window.document.body;
        if (!body || (body.innerText || "").trim()) return;
        var parsed = new DOMParser().parseFromString(${JSON.stringify(html)}, "text/html");
        if (!parsed.body || !(parsed.body.textContent || "").trim()) return;
        if (parsed.head) window.document.head.innerHTML = parsed.head.innerHTML;
        body.innerHTML = parsed.body.innerHTML;
      }, 250);
    })(); true;
  `;

  return (
    <WebView
      originWhitelist={["*"]}
      source={{ html }}
      style={{ flex: 1 }}
      showsVerticalScrollIndicator={false}
      injectedJavaScript={Platform.OS === "ios" ? restoreEmptyDocument : undefined}
      onMessage={Platform.OS === "ios" ? () => {} : undefined}
    />
  );
}
