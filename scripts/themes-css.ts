// Prints the CSS theme blocks for app/globals.css (between the THEMES markers).
import { themesCss } from "../lib/design/themes";
process.stdout.write(themesCss() + "\n");
