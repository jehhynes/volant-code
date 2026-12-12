// A :hover rule applies only inside @media (hover: hover). A touch screen applies :hover to the box a touch starts on and keeps it until
// another box is touched (iOS most of all), so a hover tint left on a row or tab after a scroll looks like a second selection.
import stylelint from 'stylelint';

const {
  createPlugin,
  utils: { report, ruleMessages },
} = stylelint;

export const ruleName = 'volant/hover-in-hover-media';

export const messages = ruleMessages(ruleName, {
  bare: (selector) => `Put "${selector}" inside @media (hover: hover), so a touch leaves no hover style behind`,
});

/** Whether every query of a @media prelude requires a pointer that hovers. */
export function hoverOnly(params) {
  return params.split(',').every((query) => !/^\s*not\b/i.test(query) && /\(\s*hover\s*:\s*hover\s*\)/i.test(query));
}

const HOVER = /:hover(?![\w-])/;

function insideHoverMedia(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'atrule' && parent.name.toLowerCase() === 'media' && hoverOnly(parent.params)) return true;
  }
  return false;
}

const rule = (enabled) => (root, result) => {
  if (!enabled) return;
  root.walkRules((node) => {
    const selector = node.selector.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"|'[^']*'/g, '""');

    if (HOVER.test(selector) && !insideHoverMedia(node)) report({ ruleName, result, node, message: messages.bare(node.selector), word: ':hover' });
  });
};

rule.ruleName = ruleName;
rule.messages = messages;

export default createPlugin(ruleName, rule);
