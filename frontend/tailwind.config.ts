import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "#f4f0e7",
        card: "#fffcf7",
        ink: "#1c1915",
        muted: "#6f675e",
        line: "#e3dbcf",
        copper: "#b4532a",
        "copper-dark": "#8a3e1e",
        pine: "#1d6b4a",
        "pine-soft": "#e5f3eb",
        danger: "#9f2d2d",
        "danger-soft": "#f8e8e6",
        amber: "#8a5a12",
        "amber-soft": "#f8efd8",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "Georgia", "serif"],
      },
      boxShadow: {
        card: "0 1px 0 rgba(28, 25, 21, 0.04), 0 16px 40px rgba(28, 25, 21, 0.06)",
      },
    },
  },
  plugins: [],
};

export default config;
