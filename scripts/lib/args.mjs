// Parse CLI arguments from a flag specification. valueFlags and booleanFlags
// hold [flag, optionKey] pairs. allowEquals adds --flag=value for value flags only.
export function parseArgs(
  argv,
  { valueFlags = [], booleanFlags = [], defaults = {}, allowEquals = false } = {},
) {
  const options = { ...defaults };
  const valueKeys = new Map(valueFlags);
  const booleanKeys = new Map(booleanFlags);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (booleanKeys.has(arg)) {
      options[booleanKeys.get(arg)] = true;
      continue;
    }
    if (valueKeys.has(arg)) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value.`);
      options[valueKeys.get(arg)] = value;
      index += 1;
      continue;
    }
    if (allowEquals) {
      const equalsIndex = arg.indexOf("=");
      if (equalsIndex > 0) {
        const key = valueKeys.get(arg.slice(0, equalsIndex));
        if (key !== undefined) {
          options[key] = arg.slice(equalsIndex + 1);
          continue;
        }
      }
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}
