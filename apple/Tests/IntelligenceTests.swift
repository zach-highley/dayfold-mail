import Foundation

@main
struct IntelligenceTests {
    static func main() async {
        let rows = [
            ("warm", "A thank you", "Your lessons helped me pass the exam. Thank you for making them."),
            ("support", "My membership", "My payment went through but I cannot access my course. Can you fix my login?"),
            ("sponsor", "Brand partnership proposal", "We'd like to sponsor your next video. Do you have a media kit and rates for a paid integration?"),
            ("finance", "Card payment receipt", "Your monthly payment of $19 was received. Keep this receipt for your records."),
            ("travel", "Boarding pass", "Your flight to Seattle departs on Monday morning. Check in before departure."),
            ("updates", "Weekly newsletter", "Here are the top stories of the week from our publication. Unsubscribe anytime.")
        ]
        let previews = rows.map { ["name": "TEST", "subject": $0.1, "preview": $0.2] }
        precondition((try? DeviceIntelligence.prompt(.brief, [])) == nil)
        precondition((try? DeviceIntelligence.prompt(.suggest, previews)) == nil)
        precondition((try? DeviceIntelligence.prompt(.classify, [["name": "TEST"]])) == nil)
        precondition((try? DeviceIntelligence.prompt(.suggest, [previews[0]])) != nil)
        print("TEST input bounds passed")
        guard CommandLine.arguments.contains("--generate") else { return }
        guard DeviceIntelligence.unavailableReason == nil else { print("TEST unavailable"); exit(2) }
        var hits = 0
        for (index, preview) in previews.enumerated() {
            let prediction = try? await DeviceIntelligence.answer(.classify, rows: [preview])["category"]
            let expected = rows[index].0
            if prediction == expected { hits += 1 }
            print("TEST category", expected, prediction == expected ? "matched" : (prediction ?? "refused or unavailable"))
        }
        // A separate everyday correspondence set exercises the two writing
        // tasks. Classifier fixtures test categorization only.
        let inbox = [
            ["name":"Jo", "subject":"Garden planning", "preview":"Which flowers should we plant in April?"],
            ["name":"Sam", "subject":"Museum visit", "preview":"Meet at the main entrance on Saturday morning."],
            ["name":"Pat", "subject":"Reading group", "preview":"Please choose one book before Friday."]
        ]
        var successes = 0
        for operation in [DeviceIntelligence.Operation.brief, .suggest] {
            do {
                let result = try await DeviceIntelligence.answer(operation, rows: operation == .brief ? inbox : [inbox[0]])
                guard let text = result["text"], !text.isEmpty else { throw DeviceIntelligence.Failure.invalid }
                print("TEST", operation.rawValue, "generated")
                successes += 1
            } catch { print("TEST", operation.rawValue, "unavailable", type(of: error)) }
        }
        print("TEST category score", hits, "/", previews.count)
        if hits < 4 || successes != 2 { exit(1) }
    }
}
