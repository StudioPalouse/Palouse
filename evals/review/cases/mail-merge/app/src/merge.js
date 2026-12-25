import Handlebars from "handlebars";

export function renderAll(template, people) {
  const letter = Handlebars.compile(template);
  return people.map((person) => letter(person));
}
