/** 화면 CSS 는 docs/design/tokens.css 의 역할 토큰만 쓴다. 원시 값(--raw-*)은 그 파일 안에서만. */
export default {
  plugins: ["stylelint-declaration-strict-value"],
  ignoreFiles: ["docs/design/tokens.css"],
  rules: {
    // 줄여 쓴 속성(border, outline …) 속의 색까지 속성과 관계없이 막는다.
    "color-no-hex": true,
    "color-named": "never",
    "function-disallowed-list": ["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color"],
    "declaration-property-value-disallowed-list": { "/.*/": ["/var\\(\\s*--raw-/"] },
    // 그림자는 토큰 하나. 고른 줄의 왼쪽 막대만 길이 + 토큰 색.
    "declaration-property-value-allowed-list": {
      "box-shadow": [
        "none",
        "/^var\\(--[a-z0-9-]+\\)$/",
        "/^inset( (0|\\d+px)){2,4} var\\(--[a-z0-9-]+\\)$/",
      ],
    },
    "scale-unlimited/declaration-strict-value": [
      [
        "/color$/",
        "fill",
        "stroke",
        "background",
        "font",
        "font-family",
        "font-size",
        "font-weight",
        "/radius$/",
      ],
      {
        ignoreValues: {
          "": ["inherit", "transparent", "currentColor", "none", "0"],
        },
        disableFix: true,
      },
    ],
  },
};
