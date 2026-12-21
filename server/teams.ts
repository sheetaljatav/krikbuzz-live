import type { Role, Team, TeamKey } from "../shared/types.ts";

// Teams and players are fictional, so no made-up statistic is ever attached to a real person.
const squad = (key: TeamKey, name: string, short: string, list: [string, Role][]): Team => ({
  key, name, short, players: list.map(([n, role], i) => ({ id: `${key}${i + 1}`, name: n, role })),
});

export const DEMO_TEAMS: Record<TeamKey, Team> = {
  A: squad("A", "Mumbai Mariners", "MUM", [
    ["Aarav Deshmukh", "bat"], ["Kabir Sawant", "bat"], ["Rohan Pathare", "bat"], ["Ishan Merchant", "wk"],
    ["Dev Kulkarni", "bat"], ["Samar Gaikwad", "ar"], ["Yash Naik", "ar"], ["Farhan Contractor", "bowl"],
    ["Omkar Bhosle", "bowl"], ["Tejas Rane", "bowl"], ["Nikhil Salvi", "bowl"],
  ]),
  B: squad("B", "Chennai Cyclones", "CHE", [
    ["Arjun Raghavan", "bat"], ["Karthik Subbu", "bat"], ["Vikram Selvan", "bat"], ["Surya Narayanan", "wk"],
    ["Ashwath Mani", "bat"], ["Pranav Iyengar", "ar"], ["Dinesh Pandian", "ar"], ["Hari Varadhan", "bowl"],
    ["Muthu Kumaran", "bowl"], ["Joel Fernandes", "bowl"], ["Bala Murugan", "bowl"],
  ]),
};

export const SECOND_TEAMS: Record<TeamKey, Team> = {
  A: squad("A", "Delhi Drifters", "DEL", [
    ["Rehan Malik", "bat"], ["Shaurya Bedi", "bat"], ["Manav Khurana", "bat"], ["Kunal Arora", "wk"],
    ["Angad Sethi", "bat"], ["Lakshya Tomar", "ar"], ["Varun Dagar", "ar"], ["Zaid Qureshi", "bowl"],
    ["Harsh Rathi", "bowl"], ["Mohit Chhikara", "bowl"], ["Gurnoor Gill", "bowl"],
  ]),
  B: squad("B", "Kolkata Comets", "KOL", [
    ["Anirban Ghosal", "bat"], ["Sourav Dutta", "bat"], ["Rik Banerjee", "bat"], ["Debjit Pal", "wk"],
    ["Imran Laskar", "bat"], ["Sayan Mitra", "ar"], ["Akash Mondal", "ar"], ["Partha Lahiri", "bowl"],
    ["Subho Kundu", "bowl"], ["Tanmoy Haldar", "bowl"], ["Nilesh Roy", "bowl"],
  ]),
};
