/* eslint-disable @typescript-eslint/naming-convention */
const Configuration = {
    extends: ["@commitlint/config-conventional"],
    /*
     * Any rules defined here will override rules from @commitlint/config-conventional
     */
    rules: {
        "header-max-length": [2, "always", 100],
        "subject-case": [0],
    },
    /*
     * Functions that return true if commitlint should ignore the given message.
     */
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call
    ignores: [(commit) => commit.includes("Merge")],
    /*
     * Whether commitlint uses the default ignore rules.
     */
    defaultIgnores: true,
};

module.exports = Configuration;
