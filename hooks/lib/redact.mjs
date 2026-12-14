// Secrets replaced with [redacted] before text is written to a file: a saved long prompt, a stopped process's command line.
// Every pattern is bounded, or reads each character one way only and stops at the first it cannot use, so the cost stays linear in the text's length.

const MARK = '[redacted]'
// A PEM block runs from BEGIN to an END line with the same label and holds only key lines and, right after BEGIN, the header lines of an
// encrypted legacy key. Line breaks are real or written \n as in JSON, and may indent the next line. No key or header line holds a CR,
// LF or backslash, and no key line a space, so each line break is read one way. A BEGIN line with no such END line takes only the key
// lines of 16 or more characters after it, so prose that quotes a BEGIN or END line keeps the rest.
const KEY = '[A-Za-z0-9+/=]'
const BREAKS = String.raw`(?:(?:\r?\n|(?:\\r)?\\n)[ \t]*)+`
const HEADERS = String.raw`(?:${BREAKS}[\w-]{1,32}: [^\r\n\\]{1,128}){0,4}`
const PEM = new RegExp(String.raw`-----BEGIN ([A-Z0-9 ]{1,64})-----(?:${HEADERS}(?:${BREAKS}${KEY}+)*${BREAKS}-----END \1-----|(?:\s+${KEY}{16,})*)`, 'g')
// A token as long as sk- keys at least, so "a bearer token" in prose stays.
const BEARER = /\b(bearer)\s+[\w.~+/=-]{16,}/gi
// An Authorization: Basic value. A plain word after it ("an Authorization: Basic credentials line") is prose and stays.
const BASIC = /\b(authorization:[ \t]*basic[ \t]+)([A-Za-z0-9+/]{8,}={0,2})/gi
const WORD = /^[A-Z]?[a-z]+$/
// Anthropic and OpenAI keys (sk-...), GitHub tokens (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_), Slack tokens (xoxa-, xoxb-, xoxp-, xoxr-),
// Google API keys (AIza...), Stripe secret and restricted keys (sk_live_, sk_test_, rk_live_, rk_test_), AWS access key ids (AKIA...),
// GitLab tokens (glpat-), npm tokens (npm_) and JWTs (three base64url parts, the first starting eyJ).
const TOKEN = /\b(?:sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[\w-]{35}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|AKIA[A-Z0-9]{16}\b|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{30,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,})/g
// The 40-character AWS secret access key after its name and = or :, spaces allowed (the form of the AWS CLI's credentials file).
const AWS_SECRET = /\b(aws_secret_access_key["']?[ \t]{0,8}[=:][ \t]{0,8}["']?)[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/gi
// A whole value of $NAME, $env:NAME, ${NAME}, ${a.b}, ${{ a.b }}, %NAME% or <name> is a variable or a placeholder, not a secret: the
// patterns below that read a value leave it. Each pattern names what ends its value, so a secret that only starts with $, % or <
// ("$ecret", a bcrypt hash, "%40bc", "${X:-literal}") is still redacted. In a command the placeholder may close a sentence or a
// Markdown span first ("--token <value>.", "`--token $TOKEN`").
const VARIABLE = String.raw`\$(?:[Ee]nv:)?\w+|\$\{[\w.]+\}|\$\{\{[ \t]*[\w.]+[ \t]*\}\}`
const PLACEHOLDER = String.raw`(?:${VARIABLE}|%\w+%|<[^<>\s]*>)`
const notAPlaceholder = end => String.raw`(?!${PLACEHOLDER}(?:${end}))`
const SHELL_END = String.raw`[.,;:!?)\x60]*(?:[\s'"]|$)`
// In a command the shell expands a variable inside double quotes too, so a double-quoted whole variable stays; a quoted literal does not.
const NOT_A_SHELL_PLACEHOLDER = String.raw`(?!(?:${PLACEHOLDER}|"(?:${VARIABLE})")(?:${SHELL_END}))`
// A shell value that starts with $( runs to its matching ), so a literal inside it is read with it, and a mysql or curl command does
// not end at a | inside one that starts a password (after -p or user:). ponytail: one level of nested parens and no ) inside quotes;
// deeper or unclosed, the value is read as before.
const SUBSTITUTION = String.raw`\$\((?:[^()\r\n]|\([^()\r\n]*\))*\)`
// The password in scheme://user:password@host; the user and the host stay. Each part is bounded and stops at the first character it cannot use.
const URL_PASSWORD = new RegExp(String.raw`\b([a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/?#@"'<>]{1,256}:)${notAPlaceholder('@')}[^\s/?#@"'<>]{1,256}@`, 'gi')
// A JSON string value whose key ends in a secret word ("password", "api_key", "accessToken"). A key that only holds one ("tokens",
// "keywords", "key") stays, and so does a value that already holds a mark. Each value character is read one way only.
const JSON_PAIR = new RegExp(String.raw`"([\w.-]{1,128})"(\s*:\s*)"${notAPlaceholder('"')}((?:[^"\\\r\n]|\\.)+)"`, 'g')
// A bare pass or pwd counts only where no letter comes before it ("bypass" stays).
const JSON_SECRET_NAME = /(?:password|passwd|secret|token|credentials?|(?:api|access|auth|client|private|secret)[_-]?key|(?<![a-z])(?:pass|pwd))$/i
// A YAML line `name: value` with a secret name, alone on its line (it may start a list item). The value is the first word or one quoted
// string; a trailing comment stays, and so do a placeholder and a value that already holds a mark.
const YAML_PAIR = new RegExp(String.raw`^([ \t]*(?:-[ \t]+)?)(["']?)([\w.-]{1,128})\2(:[ \t]+)${notAPlaceholder('[ \t]*(?:#|$)')}("[^"\r\n]*"|'[^'\r\n]*'|[^\s"']\S*)`, 'gm')
// One command: from its name to the end of the line, the next |, ;, & or backtick (a command quoted in Markdown ends there), or a
// comma, colon or full stop before a space (prose that names the command goes on to other things). A quoted string is read whole so a
// quoted value may hold them; a quote opens one only where a shell word starts (after a space, =, -p or -u), so the apostrophes in
// "it's ... doesn't" are plain characters. It always ends where it stops, so each character is read once, and an unclosed quote is
// read as one character.
const QUOTE_START = String.raw`(?<=[\s=]|-[pu])`
const SEGMENT = String.raw`(?:(?<=-p|:)${SUBSTITUTION}|[^\r\n|;&\x60'",:.]|[,:.](?!\s)|${QUOTE_START}'[^'\r\n]*'|${QUOTE_START}"[^"\r\n]*"|['"])*`
// mysql -p<password>, only in a MySQL or MariaDB client's command: elsewhere -p is mkdir -p, cp -pr or a port.
const MYSQL_COMMAND = new RegExp(String.raw`\b(?:mysql|mariadb)[\w-]*${SEGMENT}`, 'g')
const MYSQL_PASSWORD = new RegExp(String.raw`(\s-p)${NOT_A_SHELL_PLACEHOLDER}(${SUBSTITUTION}[^\s'"]*|"[^"\r\n]*"|'[^'\r\n]*'|[^\s'"]+)`, 'g')
// curl -u user:password or --user user:password, only in a curl command: elsewhere -u is docker run -u 1000:1000 or git push -u.
const CURL_COMMAND = new RegExp(String.raw`\bcurl\b${SEGMENT}`, 'g')
const CURL_PASSWORD = new RegExp(String.raw`(\s(?:-u|--user(?![\w-]))(?:[ \t]{1,8}|=)?['"]?[^\s:'"]{1,256}:)${NOT_A_SHELL_PLACEHOLDER}(${SUBSTITUTION}[^\s'"]*|[^\s'"]{1,256})`, 'g')
// --password <value> and --token <value>. A value that starts with - is the next flag, one that starts with [ or ( is usage text
// ("--token [value]"), and a plain word ("the --token flag", "use --token instead.") is prose: all stay.
const FLAG_VALUE = new RegExp(String.raw`(?<![\w-])(--(?:password|token)[ \t]{1,8})(?![-[(])${NOT_A_SHELL_PLACEHOLDER}(${SUBSTITUTION}[^\s'"]*|"[^"\r\n]{0,256}"|'[^'\r\n]{0,256}'|[^\s'"]+)`, 'g')
const PROSE_WORD = /^[A-Za-z]+[.,;:!?)]*$/
// A password in prose or on a config line: `password is X`, `password: X`, `passwd = X`, `pwd: X` (pwd takes no =, so the shell's
// PWD=/home/x stays). A plain word ("the password is required"), a value under 4 characters ("is 12 to 200"), a placeholder and a value
// that already holds a mark stay.
const PROSE_PASSWORD = new RegExp(String.raw`(?<![A-Za-z])(pass(?:word|wd)[ \t]{0,8}[:=][ \t]{0,8}|pwd[ \t]{0,8}:[ \t]{0,8}|(?:pass(?:word|wd)|pwd)[ \t]{1,8}is[ \t]{1,8})${NOT_A_SHELL_PLACEHOLDER}("[^"\r\n]{1,256}"|'[^'\r\n]{1,256}'|[^\s'"]{1,256})`, 'gi')
const proseValue = (whole, lead, value) => {
  const [, bare, trail] = /^(.*?)([.,;:!?)]*)$/.exec(value)
  return value.includes(MARK) || WORD.test(bare) || bare.length < 4 ? whole : `${lead}${MARK}${trail}`
}
// NAME=value: the name starts where no name character comes before it, so each run of name characters is tried once.
const ASSIGNMENT = /(?<![\w.-])([\w.-]{1,128})=("[^"]*"|'[^']*'|\S+)/g
// pass and pwd count only after a separator (DB_PASS), so "pass=5" and the shell's PWD stay.
const SECRET_NAME = /key|token|secret|password|passwd|credential|(?<=[_.-])(?:pass|pwd)(?![a-z])/i

export function redact(text) {
  return String(text ?? '')
    .replace(PEM, MARK)
    .replace(BEARER, `$1 ${MARK}`)
    .replace(BASIC, (whole, lead, value) => (WORD.test(value) ? whole : `${lead}${MARK}`))
    .replace(TOKEN, MARK)
    .replace(URL_PASSWORD, `$1${MARK}@`)
    .replace(JSON_PAIR, (whole, name, colon, value) => (JSON_SECRET_NAME.test(name) && !value.includes(MARK) ? `"${name}"${colon}"${MARK}"` : whole))
    .replace(YAML_PAIR, (whole, lead, quote, name, colon, value) => (JSON_SECRET_NAME.test(name) && !value.includes(MARK) ? `${lead}${quote}${name}${quote}${colon}${MARK}` : whole))
    .replace(MYSQL_COMMAND, command => command.replace(MYSQL_PASSWORD, `$1${MARK}`))
    .replace(CURL_COMMAND, command => command.replace(CURL_PASSWORD, `$1${MARK}`))
    .replace(FLAG_VALUE, (whole, flag, value) => (PROSE_WORD.test(value) ? whole : `${flag}${MARK}`))
    .replace(ASSIGNMENT, (whole, name) => (SECRET_NAME.test(name) ? `${name}=${MARK}` : whole))
    .replace(AWS_SECRET, `$1${MARK}`)
    .replace(PROSE_PASSWORD, proseValue)
}
