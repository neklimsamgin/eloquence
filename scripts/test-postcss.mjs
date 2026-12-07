// Directly run the @tailwindcss/postcss transform on globals.css to surface
// the real error that Turbopack only reports as "unexpected end of file".
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import fs from "fs";
import path from "path";

const file = path.resolve("src/app/globals.css");
const css = fs.readFileSync(file, "utf-8");
try {
  const result = await postcss([tailwind({ base: path.resolve(".") })]).process(css, {
    from: file,
  });
  console.log("POSTCSS OK, output length:", result.css.length);
} catch (e) {
  console.error("POSTCSS FAILED:", e.message);
  if (e.stack) console.error(e.stack.split("\n").slice(0, 6).join("\n"));
}
